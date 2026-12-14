#!/usr/bin/env node
/**
 * 依赖安全巡检（对应 docs/dev/依赖漏洞清单.md 的批次 C）。
 *
 * 定位：**报告为主，不阻断构建**。仓库里存在若干"上游未修 / 当前代码路径不可达"的
 * 已知项，全量清零既不现实也无收益；真正要防的是两类情况：
 *   1. 出现**新的**通告（同一个包出了新 CVE 也算新）；
 *   2. 修某个漏洞时把已评估过的项重新引进来（或降级回来）。
 * 因此维护一份「已评估基线」（按 GHSA 编号登记），只把**基线外**的通告视为需要处理。
 *
 * 为什么必须指定 registry：项目默认走 npmmirror，而镜像源不实现
 * `/-/npm/v1/security/audits/*`（会 404 NOT_IMPLEMENTED），audit 只能打官方源。
 *
 * 用法：
 *   node scripts/audit-deps.mjs                   # 报告（总是退出 0）
 *   node scripts/audit-deps.mjs --strict          # 基线外有通告则退出 1（可选门禁）
 *   node scripts/audit-deps.mjs --json            # 机器可读
 *   node scripts/audit-deps.mjs --update-baseline  # 把当前通告写入基线（reason 需人工确认）
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASELINE = path.join(ROOT, "scripts", "security-audit-baseline.json");
const DEFAULT_REGISTRY = "https://registry.npmjs.org";

const argv = process.argv.slice(2);
const asJson = argv.includes("--json");
const strict = argv.includes("--strict");
const updateBaseline = argv.includes("--update-baseline");
const registry =
  argv.find((a) => a.startsWith("--registry="))?.slice("--registry=".length) || DEFAULT_REGISTRY;

/** 已登记项的人工说明：按包名给默认措辞。 */
const REASONS = {
  unzipper: "exceljs 锁 ^0.10.11，npm overrides 在本仓库无法生效；xlsx 解析走 buffer/JSZip，不进 unzipper 路径",
  exceljs: "仅由 unzipper 传递；当前不使用流式 xlsx 读取",
  glob: "经 archiver/workbox 间接引入；通告集中在 CLI -c/--cmd、AbortSignal、root 含花括号，本项目未使用这些调用",
  tar: "mediasoup 锁 ^7.5.20；仅构建期下载预编译 worker 时解包，运行期不执行",
  mediasoup: "仅由 tar 传递；运行期不调用 tar",
  archiver: "打包脚本写 zip，不处理不可信输入",
  "archiver-utils": "由 archiver/zip-stream 传递，写 zip 路径",
  "zip-stream": "由 archiver 传递，写 zip 路径",
  rimraf: "由 archiver 的 glob 传递；本地打包脚本用",
  minimatch: "由 glob/rimraf 传递，未使用通告涉及的匹配模式",
  terser: "构建期压缩；通告为 sourcemap sourcesContent 泄露，只影响构建产物调试信息",
  "serialize-javascript": "由 @rollup/plugin-terser 传递，仅构建期",
  "vite-plugin-pwa": "仅构建期；PWA 当前默认关闭",
  "workbox-build": "由 vite-plugin-pwa 传递，仅构建期",
};

/** 跑一次 npm audit；有漏洞时 npm 退出码非 0，但 stdout 仍是合法 JSON。 */
function audit(extra = []) {
  try {
    // shell: true —— Node 24 在 Windows 上禁止不带 shell 直接 spawn .cmd/.bat（EINVAL）；
    // 参数都是无空格的简单开关，走 shell 不会被引号规则坑到。
    const out = execFileSync("npm", ["audit", "--json", `--registry=${registry}`, ...extra], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
      shell: true,
    });
    return JSON.parse(out);
  } catch (err) {
    const out = (err.stdout ?? "").toString();
    if (out.trim().startsWith("{")) return JSON.parse(out);
    throw new Error(`npm audit 执行失败：${(err.stderr ?? err.message ?? "").toString().slice(0, 500)}`);
  }
}

function advisoriesOf(pkg) {
  return (pkg.via ?? [])
    .filter((v) => typeof v === "object" && v.url)
    .map((v) => ({
      id: String(v.url).split("/").pop(),
      title: v.title,
      severity: v.severity,
      range: v.range,
    }));
}

/** 每个受影响包一行：自身通告 + 若为纯聚合行则记录上游包名。 */
function collect(report) {
  return Object.entries(report.vulnerabilities ?? {}).map(([name, v]) => ({
    name,
    severity: v.severity,
    advisories: advisoriesOf(v),
    transitiveOf: (v.via ?? []).filter((x) => typeof x === "string"),
    fixAvailable: v.fixAvailable !== false,
  }));
}

function readBaseline() {
  try {
    return JSON.parse(fs.readFileSync(BASELINE, "utf8"));
  } catch {
    return { updatedAt: null, accepted: [] };
  }
}

// ── 主流程 ──────────────────────────────────────────────────────────────
let full;
let prod;
try {
  full = audit();
  prod = audit(["--omit=dev"]);
} catch (err) {
  // 巡检不该让构建挂掉：网络不可达 / 镜像源不支持审计时只告警
  console.error(`[audit] 跳过：${err.message}`);
  console.error("[audit] 提示：audit 必须打官方 registry（镜像源不实现该接口）");
  process.exit(strict ? 1 : 0);
}

const baseline = readBaseline();
const acceptedIds = new Set(baseline.accepted.map((a) => a.id));
const packages = collect(full);
const advisoryTotal = packages.reduce((n, p) => n + p.advisories.length, 0);

if (updateBaseline) {
  const byId = new Map(baseline.accepted.map((a) => [a.id, a]));
  const seen = new Set();
  const next = [];
  for (const p of packages) {
    for (const a of p.advisories) {
      if (seen.has(a.id)) continue;
      seen.add(a.id);
      next.push({
        id: a.id,
        package: p.name,
        severity: p.severity,
        range: a.range,
        reason: byId.get(a.id)?.reason ?? REASONS[p.name] ?? "待评估",
      });
    }
  }
  next.sort((x, y) => x.package.localeCompare(y.package) || x.id.localeCompare(y.id));
  const body = { updatedAt: new Date().toISOString().slice(0, 10), accepted: next };
  fs.writeFileSync(BASELINE, `${JSON.stringify(body, null, 2)}\n`);
  console.log(`[audit] 基线已更新：${next.length} 条 -> ${path.relative(ROOT, BASELINE)}`);
  process.exit(0);
}

// 纯聚合行（exceljs ← unzipper）自身没有通告：上游全部已登记时视为已登记
const byName = new Map(packages.map((p) => [p.name, p]));
function isKnown(name, seen = new Set()) {
  if (seen.has(name)) return true;
  seen.add(name);
  const p = byName.get(name);
  if (!p) return true; // 已不在报告里（例如已被上游移除）
  if (p.advisories.length) return p.advisories.every((a) => acceptedIds.has(a.id));
  return p.transitiveOf.every((dep) => isKnown(dep, seen));
}

const unknown = packages.filter((p) => !isKnown(p.name));
const meta = full.metadata?.vulnerabilities ?? {};
const pmeta = prod.metadata?.vulnerabilities ?? {};

if (asJson) {
  console.log(
    JSON.stringify({ meta, prodMeta: pmeta, advisoryTotal, baselineSize: acceptedIds.size, unknown }, null, 2),
  );
} else {
  const RANK = { critical: 0, high: 1, moderate: 2, low: 3, info: 4 };
  const pad = (s, n) => String(s).padEnd(n);
  console.log(
    `[audit] 全量 ${meta.total ?? 0} 个包（critical ${meta.critical ?? 0} / high ${meta.high ?? 0} / moderate ${meta.moderate ?? 0} / low ${meta.low ?? 0}）` +
      `　仅生产 ${pmeta.total ?? 0} 个包（high ${pmeta.high ?? 0}）`,
  );
  console.log(
    `[audit] 通告 ${advisoryTotal} 条，已登记基线 ${acceptedIds.size} 条，基线外 ${unknown.length} 个包`,
  );
  if (unknown.length) {
    console.log("\n[audit] 需要评估（基线外）：");
    for (const p of unknown.sort((a, b) => (RANK[a.severity] ?? 9) - (RANK[b.severity] ?? 9))) {
      const own = p.advisories.filter((a) => !acceptedIds.has(a.id));
      if (own.length) {
        for (const a of own) console.log(`  ${pad(p.severity, 9)}${pad(p.name, 26)}${a.id}  ${a.title ?? ""}`);
      } else {
        console.log(`  ${pad(p.severity, 9)}${pad(p.name, 26)}传递自 ${p.transitiveOf.join(",")}`);
      }
    }
    console.log("  → 评估后跑 `node scripts/audit-deps.mjs --update-baseline` 登记（reason 请人工确认）");
  } else {
    console.log("[audit] 无基线外通告。");
  }
}

process.exit(strict && unknown.length ? 1 : 0);
