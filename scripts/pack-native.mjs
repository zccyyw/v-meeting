#!/usr/bin/env node
/**
 * Build an offline native release under dist/native/.
 * MUST run on the same OS/CPU as the target (Linux x64 or arm64) so mediasoup natives match.
 */
import {
  cpSync,
  mkdirSync,
  rmSync,
  existsSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  chmodSync,
} from "node:fs";
import { join, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const platform = process.platform;
const arch = process.arch === "arm64" ? "arm64" : process.arch === "x64" ? "x64" : process.arch;
const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
// 版本号：优先 MEETING_VERSION 环境变量，其次 package.json 的 version，
// 最后回退到日期戳。统一 semver，便于升级时比对与回滚。
let pkgVersion = stamp;
try {
  pkgVersion = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version || stamp;
} catch {}
const version = process.env.MEETING_VERSION || pkgVersion;
/**
 * 基线模式：PACK_NATIVE_PAYLOAD=<payload.tar.gz>
 * 直接复用 CI 基线容器（glibc 2.17 / 2.28）产出的 payload，跳过本机编译。
 * 原因：本 runner 是 Ubuntu 24.04（glibc 2.39），在这里编译出的 better-sqlite3 /
 * mediasoup-worker 无法在麒麟 V10 SP1（2.17）等目标机上加载。
 */
const payloadTar = process.env.PACK_NATIVE_PAYLOAD || "";
/** 基线标识（如 glibc217 / glibc228），仅用于命名与元信息 */
const baseline = process.env.PACK_NATIVE_BASELINE || "";
const outRoot = join(root, "dist", "native");
const bundleName = `meeting-native-${arch}${baseline ? "-" + baseline : ""}-${version}`;
const bundleDir = join(outRoot, bundleName);

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {
    cwd: opts.cwd || root,
    stdio: "inherit",
    shell: true,
    env: { ...process.env, ...opts.env },
  });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

/**
 * 文本扩展名白名单：这些文件入包前统一归一为 LF。
 * Windows 开发机工作区可能持有 CRLF，直接入包会在 Linux 目标机上
 * 执行失败（"bad interpreter: /bin/bash^M"）。
 * node_modules 不在此列——数万文件读一遍太慢，且 npm 包自身管理换行符。
 */
const TEXT_EXT = new Set([".sh", ".mjs", ".cjs", ".js", ".json", ".yml", ".yaml", ".conf", ".service", ".env", ".md", ".txt", ".spec"]);

function copy(src, dest) {
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(src, dest, { recursive: true });
}

/** 拷贝单个文本文件并归一换行符为 LF（用于部署脚本/配置等小文件集合）。 */
function copyTextLf(src, dest) {
  const text = readFileSync(src, "utf8").replace(/\r\n/g, "\n");
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, text);
}

/** 递归拷贝并对 TEXT_EXT 文件做 LF 归一（跳过 node_modules，性能考虑）。 */
function copyNormalized(srcDir, destDir) {
  mkdirSync(destDir, { recursive: true });
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const s = join(srcDir, entry.name);
    const d = join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyNormalized(s, d);
    } else if (TEXT_EXT.has(extname(entry.name).toLowerCase())) {
      copyTextLf(s, d);
    } else {
      mkdirSync(dirname(d), { recursive: true });
      cpSync(s, d);
    }
  }
}

if (platform !== "linux") {
  console.warn(
    `[pack-native] WARNING: current OS is ${platform}. mediasoup native addons in the tarball will match THIS machine, not Linux/${arch} targets.`,
  );
  console.warn(
    "[pack-native] Build the release on a Linux x64/arm64 host (or Kylin aarch64 CI) for production.",
  );
  if (process.env.PACK_NATIVE_FORCE !== "1") {
    console.error("Refusing to pack. Set PACK_NATIVE_FORCE=1 to override (dev only).");
    process.exit(1);
  }
}

console.log(`→ pack-native for linux-${arch}`);

rmSync(bundleDir, { recursive: true, force: true });

/** 是否把 Node 运行时打进包内（与 rpm/deb 一致：目标机无需预装 Node） */
let nodeBundled = false;

if (payloadTar) {
  console.log(`→ reuse baseline payload: ${payloadTar} (baseline=${baseline || "n/a"})`);
  const tmp = join(outRoot, ".payload-extract");
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  run("tar", ["-xzf", payloadTar, "-C", tmp]);
  mkdirSync(bundleDir, { recursive: true });
  // payload 布局 opt/meeting/app/{node_modules,serve,front} → bundle/app/*
  copy(join(tmp, "opt", "meeting", "app"), join(bundleDir, "app"));
  // payload 里还有构建时嵌入的基线 Node（opt/meeting/runtime/bin/node，rpm/deb 正是用它）。
  // 一并带走，native 包才与 rpm/deb 行为一致、目标机无需自备 Node。
  const payloadRuntime = join(tmp, "opt", "meeting", "runtime");
  if (existsSync(join(payloadRuntime, "bin", "node"))) {
    copy(payloadRuntime, join(bundleDir, "runtime"));
    nodeBundled = true;
    console.log("→ bundled Node runtime from payload: runtime/bin/node");
  } else {
    console.warn(
      "[pack-native] WARNING: payload 内未找到 opt/meeting/runtime/bin/node —— 该包将要求目标机自备 Node 20+",
    );
  }
  // gen-cert.mjs 从 bin/node_modules 解析 node-forge。下面的 copyNormalized
  // 会跳过 node_modules，所以必须显式把 payload 里那份带进 bundle。
  const payloadForge = join(tmp, "opt", "meeting", "bin", "node_modules", "node-forge");
  if (existsSync(payloadForge)) {
    copy(payloadForge, join(bundleDir, "bin", "node_modules", "node-forge"));
  }
  rmSync(tmp, { recursive: true, force: true });
} else {
  console.log("→ build packages");
  run("npm", ["run", "build:shared"]);
  run("npm", ["run", "build", "-w", "@meeting/api"]);
  run("npm", ["run", "build", "-w", "@meeting/realtime"]);
  run("npm", ["run", "build", "-w", "@meeting/front"], {
    env: {
      VITE_API_BASE: process.env.VITE_API_BASE || "/api",
      VITE_WS_URL: process.env.VITE_WS_URL || "auto",
    },
  });

  // 生产依赖：复用构建宿主已安装的 node_modules（原生模块架构与宿主一致——
  // CI 的 arm64 构建运行在 arm64 容器中）。不在 staging 重复 npm install：
  // 1) 避免 mediasoup postinstall 二次获取/编译 worker（qemu 下曾耗时数小时）
  // 2) 避免 qemu 下全量解压数万个文件
  // 先用 npm prune --omit=dev 裁掉 devDependencies，再复制进 bundle。
  // gen-cert.mjs 从 bin/node_modules 解析 node-forge；它是根 devDependency，
  // 马上要执行的 prune 会删掉它，故先复制一份（与 build-rpm.sh 一致）。
  // 后面 copyNormalized 明确跳过 node_modules，这份不会被覆盖。
  const forgeSrc = join(root, "node_modules", "node-forge");
  if (existsSync(forgeSrc)) {
    copy(forgeSrc, join(bundleDir, "bin", "node_modules", "node-forge"));
  } else {
    console.warn("[pack-native] WARNING: 缺少 node-forge，包内 gen-cert.mjs 将不可用");
  }

  console.log("→ npm prune --omit=dev (reuse build-host node_modules)");
  run("npm", ["prune", "--omit=dev", "--no-audit", "--no-fund"]);

  mkdirSync(bundleDir, { recursive: true });
  copy(join(root, "node_modules"), join(bundleDir, "app", "node_modules"));
  for (const name of ["shared", "db", "api", "realtime"]) {
    const nmDir = join(root, "serve", name, "node_modules");
    if (existsSync(nmDir)) {
      copy(nmDir, join(bundleDir, "app", "serve", name, "node_modules"));
    }
  }
  // 与 deploy/rpm/build-rpm.sh 对齐：只带 package.json + dist（含 SQL），
  // 不再把 serve/**/src、tsconfig、*.test.ts、*.d.ts 全量搬进包。
  for (const name of ["shared", "db", "api", "realtime"]) {
    const src = join(root, "serve", name);
    const dst = join(bundleDir, "app", "serve", name);
    copy(join(src, "package.json"), join(dst, "package.json"));
    copy(join(src, "dist"), join(dst, "dist"));
    const sql = join(src, "src", "sql");
    if (existsSync(sql)) copy(sql, join(dst, "dist", "sql"));
  }
  copy(join(root, "front", "dist"), join(bundleDir, "app", "front"));

  // 与 rpm 链共用同一份裁剪逻辑，避免两条链各自漂移。
  console.log("→ prune payload to runtime dependency closure");
  run("node", [join(root, "scripts", "prune-payload.mjs"), join(bundleDir, "app")]);

  // 本地构建同样内嵌当前 Node 运行时（与 CI payload 路径一致）。
  // 注意只在 Linux 宿主上做：非 Linux（如 Windows 开发机的 PACK_NATIVE_FORCE=1）
  // 内嵌的会是 Windows 可执行文件，反而误导。
  if (platform === "linux") {
    const hostNode = process.execPath;
    if (existsSync(hostNode)) {
      mkdirSync(join(bundleDir, "runtime", "bin"), { recursive: true });
      cpSync(hostNode, join(bundleDir, "runtime", "bin", "node"));
      chmodSync(join(bundleDir, "runtime", "bin", "node"), 0o755);
      nodeBundled = true;
      console.log(`→ bundled host Node runtime: ${hostNode} (${process.version})`);
    }
  } else {
    console.warn(
      `[pack-native] NOTE: 宿主为 ${platform}，未内嵌 Node 运行时；该包需目标机自备 Node 20+`,
    );
  }
}

// 部署侧小文件集合：LF 归一入包（bin/conf/systemd/install.sh/INSTALL.md）
copyNormalized(join(root, "deploy", "native", "bin"), join(bundleDir, "bin"));
copyNormalized(join(root, "deploy", "native", "conf"), join(bundleDir, "conf"));
copyNormalized(join(root, "deploy", "native", "systemd"), join(bundleDir, "systemd"));
copyTextLf(join(root, "deploy", "native", "install.sh"), join(bundleDir, "install.sh"));
copyTextLf(join(root, "deploy", "native", "INSTALL.md"), join(bundleDir, "INSTALL.md"));

writeFileSync(join(bundleDir, "ARCH.txt"), arch + "\n");
writeFileSync(join(bundleDir, "VERSION"), version + "\n");
writeFileSync(
  join(bundleDir, "BUILD.txt"),
  [
    `platform=${platform}`,
    `arch=${arch}`,
    `version=${version}`,
    `node=${process.version}`,
    `date=${new Date().toISOString()}`,
    `glibc_baseline=${baseline || "host"}`,
    `native_source=${payloadTar ? "baseline-payload" : "local-build"}`,
    `node_bundled=${nodeBundled ? "yes" : "no"}`,
    `vite_api_base=${process.env.VITE_API_BASE || "/api"}`,
    `vite_ws_url=${process.env.VITE_WS_URL || "auto"}`,
  ].join("\n") + "\n",
);

try {
  chmodSync(join(bundleDir, "install.sh"), 0o755);
  chmodSync(join(bundleDir, "bin", "start-all.sh"), 0o755);
  chmodSync(join(bundleDir, "bin", "stop-all.sh"), 0o755);
  chmodSync(join(bundleDir, "bin", "gateway.mjs"), 0o755);
  chmodSync(join(bundleDir, "bin", "genssl.sh"), 0o755);
} catch {
  /* windows pack host */
}

// Native 离线包不再内嵌 .tar.gz：以目录形式交付，由 CI release job 整体打成 .zip
// （顶层目录重命名为与 zip 同名，避免双重嵌套与冗余体积）。

writeFileSync(
  join(outRoot, "README.txt"),
  [
    `Offline native bundle: ${bundleName}/`,
    `Arch: ${arch}  (install on matching Linux CPU)`,
    `glibc baseline: ${baseline || "host build"}`,
    `bundled Node runtime: ${nodeBundled ? "yes (runtime/bin/node)" : "NO - target needs Node.js 20+ in PATH"}`,
    "",
    "On target:",
    "  unzip meeting-native-*.zip   # 解压后进入同名目录",
    "  cd meeting-native-*/",
    "  sudo ./install.sh",
    "",
    "See INSTALL.md inside the bundle.",
    "",
  ].join("\n"),
);

console.log(`✓ packed ${bundleDir}`);
