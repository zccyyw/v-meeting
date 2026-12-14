/**
 * 宿主机 mediasoup worker 可运行性验证（诊断用，不启动业务服务）。
 * 1) 走 mediasoup 官方入口 createWorker + createRouter —— 真实代码路径（含 fd3/fd4 通道握手）
 * 2) 若失败，再做一次裸 spawn 对照，打印真实退出码（判断是 0xC0000005 还是其它）
 */
import { spawn } from "node:child_process";
import path from "node:path";

const VERSION = "3.22.0";
const exe = path.resolve("node_modules/mediasoup/worker/out/Release/mediasoup-worker.exe");

function hex(code) {
  if (code === null || code === undefined) return "null";
  return `0x${(code >>> 0).toString(16).toUpperCase()} (${code})`;
}

function log(...a) {
  console.log("[diag]", ...a);
}

// ── 1. 官方入口 ──
async function viaApi() {
  const ms = await import("mediasoup");
  const mod = ms.default ?? ms;
  const t0 = Date.now();
  const worker = await mod.createWorker({
    logLevel: "warn",
    logTags: ["info", "ice", "dtls", "rtp", "srtp", "rtcp"],
    rtcMinPort: Number(process.env.RTC_MIN_PORT ?? 40000),
    rtcMaxPort: Number(process.env.RTC_MAX_PORT ?? 40010),
  });
  log(`createWorker OK in ${Date.now() - t0}ms, pid=${worker.pid}`);
  worker.on("died", (e) => log("worker died:", e?.message));
  const router = await worker.createRouter({
    mediaCodecs: [
      { kind: "audio", mimeType: "audio/opus", clockRate: 48000, channels: 2 },
      {
        kind: "video",
        mimeType: "video/VP8",
        clockRate: 90000,
        parameters: { "x-google-start-bitrate": 1000 },
      },
    ],
  });
  log(`createRouter OK: rtpCapabilities codecs=${router.rtpCapabilities.codecs.length}`);
  const transport = await router.createWebRtcTransport({
    listenIps: [{ ip: "0.0.0.0", announcedIp: process.env.MEDIASOUP_ANNOUNCED_IP || "127.0.0.1" }],
    enableUdp: true,
    enableTcp: true,
    preferUdp: true,
  });
  log(`createWebRtcTransport OK: ${transport.id} iceCandidates=${transport.iceCandidates.length}`);
  transport.close();
  router.close();
  worker.close();
  log("清理完成");
}

// ── 2. 裸 spawn 对照 ──
function rawSpawn() {
  return new Promise((resolve) => {
    const child = spawn(
      exe,
      ["--logLevel=warn", "--rtcMinPort=40000", "--rtcMaxPort=40010"],
      {
        env: { ...process.env, MEDIASOUP_VERSION: VERSION },
        stdio: ["ignore", "pipe", "pipe", "pipe", "pipe"],
        windowsHide: true,
      },
    );
    const t0 = Date.now();
    let out = "";
    let err = "";
    let alive = false;
    child.stdout.on("data", (d) => (out += d.toString()));
    child.stderr.on("data", (d) => (err += d.toString()));
    child.on("spawn", () => {
      log(`raw spawn: pid=${child.pid}`);
    });
    child.on("error", (e) => {
      log("raw spawn error:", e.message);
    });
    child.on("exit", (code, signal) => {
      log(
        `raw spawn: exit=${hex(code)} signal=${signal} after ${Date.now() - t0}ms${alive ? "（曾存活>1.5s）" : ""}`,
      );
      if (out.trim()) log("raw stdout:", out.trim().slice(0, 400));
      if (err.trim()) log("raw stderr:", err.trim().slice(0, 400));
      resolve();
    });
    setTimeout(() => {
      alive = child.exitCode === null;
      if (alive) {
        log("raw spawn: 存活 >1.5s —— 进程未被杀");
        try {
          child.kill();
        } catch {}
      }
    }, 1500);
  });
}

const t = setTimeout(() => {
  log("总超时 25s，强制退出");
  process.exit(3);
}, 25_000);
t.unref();

try {
  await viaApi();
  log("结论：本机 mediasoup worker 可正常运行（createWorker/createRouter/transport 全通）");
  process.exit(0);
} catch (err) {
  log("官方入口失败:", err?.message ?? err);
  await rawSpawn();
  process.exit(1);
}
