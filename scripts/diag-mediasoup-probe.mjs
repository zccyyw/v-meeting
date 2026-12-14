/**
 * 单次 spawn 探针：node diag-mediasoup-probe.mjs <exe路径> [管道数,默认4] [版本,默认3.22.0]
 * 输出一行 JSON，便于批量对照。
 */
import { spawn } from "node:child_process";
import path from "node:path";

const [exeArg, stdioArg, verArg] = process.argv.slice(2);
const exe = path.resolve(exeArg ?? "node_modules/mediasoup/worker/out/Release/mediasoup-worker.exe");
const extraPipes = Number(stdioArg ?? 4);
const version = verArg ?? "3.22.0";

const stdio = ["ignore", ...Array.from({ length: extraPipes }, () => "pipe")];
const env = { ...process.env, MEDIASOUP_VERSION: version };

const child = spawn(exe, ["--logLevel=warn", "--rtcMinPort=40000", "--rtcMaxPort=40010"], {
  env,
  stdio,
  windowsHide: true,
});

const t0 = Date.now();
let out = "";
let err = "";
let survived = false;

child.stdout?.on("data", (d) => (out += d.toString()));
child.stderr?.on("data", (d) => (err += d.toString()));
child.on("error", (e) => {
  console.log(JSON.stringify({ exe, ok: false, error: e.message }));
  process.exit(0);
});

const timer = setTimeout(() => {
  if (child.exitCode === null) {
    survived = true;
    try {
      child.kill();
    } catch {}
  }
}, 1200);

child.on("exit", (code, signal) => {
  clearTimeout(timer);
  console.log(
    JSON.stringify({
      exe,
      survived,
      ms: Date.now() - t0,
      code: code === null ? null : `0x${(code >>> 0).toString(16).toUpperCase()}`,
      signal,
      stdout: out.trim().slice(0, 200),
      stderr: err.trim().slice(0, 200),
    }),
  );
  process.exit(0);
});
