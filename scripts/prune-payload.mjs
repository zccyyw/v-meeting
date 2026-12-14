#!/usr/bin/env node
/**
 * Trim an assembled /opt/meeting/app payload down to its runtime dependency closure.
 *
 * Why `npm prune --omit=dev` alone is not enough:
 *   This repo uses npm workspaces, so the front-end's *production* dependencies
 *   (antd, @ant-design/icons, lucide-react, @tiptap, react ...) are hoisted into
 *   the root node_modules. They survive --omit=dev and are then copied wholesale
 *   into the package by build-rpm.sh, even though the server only serves the
 *   already-built front/dist static files.
 *
 * What this script does:
 *   1. Collect the dependencies of the four server workspaces.
 *   2. Walk the dependency closure using Node's own resolution rule
 *      (`<dir>/node_modules/<name>` walking upwards), so hoisted and nested
 *      packages are both handled.
 *   3. Remove root node_modules entries not reachable from that closure.
 *      Symlinks (notably @meeting/* workspace links) are always kept.
 *   4. Strip documentation / type / test / source artefacts from what remains.
 *   5. Remove well-known native-build intermediates.
 *
 * Deliberately conservative:
 *   - `worker/out/**` is NOT touched (mediasoup-worker binary lives there).
 *   - LICENSE* files are kept (compliance).
 *   - Only files under node_modules are touched; package.json / dist / front / bin
 *     are never modified.
 *
 * Usage:
 *   node scripts/prune-payload.mjs <app-dir> [--dry-run] [--json]
 *
 * <app-dir> is any directory containing node_modules/ and serve/{shared,db,...}/.
 * It can be the repo root (useful for a dry run) or the staging app/ directory.
 */
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const asJson = args.includes("--json");
const appDir = path.resolve(args.find((a) => !a.startsWith("--")) ?? ".");

const rootNm = path.join(appDir, "node_modules");
const serveDir = path.join(appDir, "serve");
const workspaces = ["shared", "db", "api", "realtime"];

// gen-cert.mjs resolves node-forge from bin/node_modules; keep it in the closure
// so the allow-list stays a single source of truth for both payload paths.
const extraRoots = ["node-forge"];

if (!fs.existsSync(rootNm)) {
  console.error(`[prune] node_modules not found: ${rootNm}`);
  process.exit(1);
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}

function depNames(pkg) {
  const names = [];
  for (const key of ["dependencies", "optionalDependencies", "peerDependencies"]) {
    for (const name of Object.keys(pkg[key] ?? {})) names.push(name);
  }
  return names;
}

// Node module resolution: from `fromDir`, look at <dir>/node_modules/<name>,
// then repeat from the parent directory. Symlinked workspace packages resolve
// the same way as real directories.
function resolvePackage(name, fromDir) {
  let dir = fromDir;
  for (;;) {
    const candidate = path.join(dir, "node_modules", name);
    if (fs.existsSync(path.join(candidate, "package.json"))) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

// ---- 1. root entry points -------------------------------------------------
// Resolve each dependency *from its own workspace directory*: npm may hoist a
// package to app/node_modules or nest it in serve/<ws>/node_modules, and the
// layout differs between a dev host and the rpm build container. Resolving
// everything from appDir misses nested installs and builds a wrong allow-list.
const queue = [];
let rootEntries = 0;
for (const name of extraRoots) { queue.push({ name, from: appDir }); rootEntries++; }
for (const ws of workspaces) {
  const wsDir = path.join(serveDir, ws);
  const pkg = readJson(path.join(wsDir, "package.json"));
  for (const name of depNames(pkg)) { queue.push({ name, from: wsDir }); rootEntries++; }
}

// ---- 2. transitive closure ------------------------------------------------
const keep = new Set();
const missing = new Set();
while (queue.length) {
  const { name, from } = queue.shift();
  const dir = resolvePackage(name, from);
  if (!dir) {
    // peerDependencies are frequently not installed; that is fine.
    missing.add(name);
    continue;
  }
  if (keep.has(dir)) continue;
  keep.add(dir);
  const pkg = readJson(path.join(dir, "package.json"));
  for (const dep of depNames(pkg)) queue.push({ name: dep, from: dir });
}

// Top-level entry name of a path relative to root node_modules:
// "fastify" or "@fastify/cors".
function topName(rel) {
  const parts = rel.split(path.sep);
  return parts[0].startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

const keepTop = new Set();
for (const dir of keep) {
  const rel = path.relative(rootNm, dir);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) continue;
  keepTop.add(topName(rel));
}
// npm workspace links and npm's internal bookkeeping must survive.
for (const name of ["@meeting/shared", "@meeting/db", "@meeting/api", "@meeting/realtime"]) {
  keepTop.add(name);
}

// ---- 3. size helper -------------------------------------------------------
let removedEntries = 0;
let removedBytes = 0;
const removedNames = [];
let trimmedFiles = 0;
let trimmedBytes = 0;

function dirSize(target) {
  let total = 0;
  const stack = [target];
  while (stack.length) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      const full = path.join(current, ent.name);
      try {
        const st = fs.lstatSync(full);
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) stack.push(full);
        else total += st.size;
      } catch {
        /* vanished */
      }
    }
  }
  return total;
}

function remove(target, isDir) {
  const bytes = isDir ? dirSize(target) : (() => {
    try { return fs.lstatSync(target).size; } catch { return 0; }
  })();
  removedEntries += 1;
  removedBytes += bytes;
  if (!dryRun) fs.rmSync(target, { recursive: true, force: true });
}

function strip(target, isDir) {
  const bytes = isDir ? dirSize(target) : (() => {
    try { return fs.lstatSync(target).size; } catch { return 0; }
  })();
  trimmedFiles += 1;
  trimmedBytes += bytes;
  if (!dryRun) fs.rmSync(target, { recursive: true, force: true });
}

// ---- 4. remove unreachable root node_modules entries ----------------------
const junkDirs = new Set([
  "docs", "doc", "test", "tests", "__tests__", "examples", "example",
  "fixtures", "coverage", ".github", ".circleci", ".idea", ".vscode",
]);
const junkFiles = /^(readme|changelog|changes|history|contributing|authors|contributors)(\b|[-._]).*|\.npmignore$|\.eslintrc.*$|\.prettierrc.*$|\.editorconfig$|\.gitattributes$|tsconfig\.json$|makefile$|appveyor\.yml$|\.travis\.yml$/i;
const junkExts = [".d.ts", ".map", ".ts", ".tsx", ".mts", ".cts", ".flow"];
const licenseRe = /^licen[cs]e/i;

function isJunkFile(lower) {
  if (licenseRe.test(lower)) return false; // compliance: keep every LICENSE*
  return lower.endsWith(".md") || junkFiles.test(lower) ||
    junkExts.some((ext) => lower.endsWith(ext));
}

// Recurse into a runtime code tree and remove files only.
function trimFiles(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const ent of entries) {
    const full = path.join(dir, ent.name);
    if (ent.isSymbolicLink()) continue;
    if (ent.isDirectory()) trimFiles(full);
    else if (ent.isFile() && isJunkFile(ent.name.toLowerCase())) strip(full, false);
  }
}

// Junk directories are removed ONLY at a package root. Deleting any directory
// named "doc"/"test"/"example" at arbitrary depth is unsafe: runtime code trees
// legitimately contain such folders (exceljs was reported MODULE_NOT_FOUND
// after an over-eager recursive delete).
function trimPackage(pkgDir) {
  let entries;
  try {
    entries = fs.readdirSync(pkgDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const ent of entries) {
    const full = path.join(pkgDir, ent.name);
    if (ent.isSymbolicLink()) continue;
    const lower = ent.name.toLowerCase();
    if (ent.isDirectory()) {
      if (junkDirs.has(lower)) { strip(full, true); continue; }
      trimFiles(full);
    } else if (ent.isFile() && isJunkFile(lower)) {
      strip(full, false);
    }
  }
}

function trimNodeModules(nmDir) {
  let entries;
  try {
    entries = fs.readdirSync(nmDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const ent of entries) {
    if (ent.isSymbolicLink() || !ent.isDirectory()) continue;
    const full = path.join(nmDir, ent.name);
    if (ent.name.startsWith("@")) {
      let children;
      try {
        children = fs.readdirSync(full, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const child of children) {
        if (child.isSymbolicLink() || !child.isDirectory()) continue;
        trimPackage(path.join(full, child.name));
      }
    } else {
      trimPackage(full);
    }
  }
}

for (const ent of fs.readdirSync(rootNm, { withFileTypes: true })) {
  const full = path.join(rootNm, ent.name);
  if (ent.isSymbolicLink()) continue; // @meeting/* links included
  if (ent.name === ".package-lock.json" || ent.name === ".bin") continue;
  if (ent.isDirectory() && ent.name.startsWith("@")) {
    let children;
    try {
      children = fs.readdirSync(full, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const child of children) {
      const childFull = path.join(full, child.name);
      const qualified = `${ent.name}/${child.name}`;
      if (child.isSymbolicLink() || keepTop.has(qualified)) continue;
      // Some npm versions place non-package files in a scope dir; keep those.
      if (child.isDirectory() && !fs.existsSync(path.join(childFull, "package.json"))) continue;
      removedNames.push(qualified);
      remove(childFull, child.isDirectory());
    }
    try {
      if (fs.readdirSync(full).length === 0) remove(full, true);
    } catch {
      /* ignore */
    }
    continue;
  }
  if (keepTop.has(ent.name)) continue;
  removedNames.push(ent.name);
  remove(full, ent.isDirectory());
}

// ---- 5. strip artefacts from everything that remains ----------------------
trimNodeModules(rootNm);
for (const ws of workspaces) {
  const nested = path.join(serveDir, ws, "node_modules");
  if (fs.existsSync(nested)) trimNodeModules(nested);
}

// Native-build intermediates (runtime only needs the final binary / .node).
const nativeJunk = [
  ["better-sqlite3", "build", "Release", "obj"],
  ["better-sqlite3", "build", "Release", "deps"],
  ["mediasoup", "worker", "subprojects"],
];
for (const parts of nativeJunk) {
  const target = path.join(rootNm, ...parts);
  if (fs.existsSync(target)) strip(target, true);
}

// ---- 6. report ------------------------------------------------------------
const summary = {
  appDir,
  dryRun,
  rootEntries,
  closurePackages: keep.size,
  keptTopLevel: keepTop.size,
  unresolvedPeers: [...missing].sort(),
  keptTopNames: [...keepTop].sort(),
  removedTopNames: removedNames.sort(),
  removedEntries,
  removedMiB: +(removedBytes / 1024 / 1024).toFixed(1),
  trimmedFiles,
  trimmedMiB: +(trimmedBytes / 1024 / 1024).toFixed(1),
};
if (asJson) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log(`[prune] ${dryRun ? "DRY RUN" : "applied"} on ${appDir}`);
  console.log(`[prune] roots=${summary.rootEntries} closure=${summary.closurePackages} keptTop=${summary.keptTopLevel}`);
  console.log(`[prune] unreachable entries removed=${summary.removedEntries} (${summary.removedMiB} MiB)`);
  console.log(`[prune] artefacts stripped=${summary.trimmedFiles} (${summary.trimmedMiB} MiB)`);
  if (summary.unresolvedPeers.length) {
    console.log(`[prune] unresolved (expected: optional peers): ${summary.unresolvedPeers.join(", ")}`);
  }
}
