/**
 * Apply generated SQL files to remote D1, resumably.
 *
 * Usage:
 *   node scripts/apply_sql.mjs <dir> [--only prefix] [--from n] [--to n] [--shard i/n] [--state file] [--files a.sql,b.sql]
 *
 * Tracks finished files in <dir>/applied.json (filename -> byte size), so a
 * crash, timeout or server restart resumes where it stopped. Every generated
 * statement is INSERT OR REPLACE, so re-applying a chunk is harmless anyway.
 */
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const DB = "ilm-naafi-db";
const root = path.resolve(import.meta.dirname, "..");

const args = process.argv.slice(2);
const flagValues = new Set(["--state", "--only", "--from", "--to", "--shard", "--files"]);
let dirArg = null;
for (let i = 0; i < args.length; i += 1) {
  if (flagValues.has(args[i])) {
    i += 1;
    continue;
  }
  if (!args[i].startsWith("--")) {
    dirArg = args[i];
    break;
  }
}
if (!dirArg) {
  console.error("usage: node scripts/apply_sql.mjs <dir> [--only prefix] [--from n] [--to n] [--shard i/n] [--state file]");
  process.exit(2);
}
const dir = path.resolve(root, dirArg);
const stateArg = args.indexOf("--state");
const stateFile = stateArg > -1 ? path.resolve(root, args[stateArg + 1]) : path.join(dir, "applied.json");

const onlyArg = args.indexOf("--only");
const only = onlyArg > -1 ? args[onlyArg + 1] : null;
const filesArg = args.indexOf("--files");
const includeFiles =
  filesArg > -1
    ? new Set(args[filesArg + 1].split(",").map((f) => f.trim()).filter(Boolean))
    : null;
const fromArg = args.indexOf("--from");
const fromIdx = fromArg > -1 ? Number(args[fromArg + 1]) : 0;
const toArg = args.indexOf("--to");
const toIdx = toArg > -1 ? Number(args[toArg + 1]) : Number.MAX_SAFE_INTEGER;
const shardArg = args.indexOf("--shard");
const shard = shardArg > -1 ? args[shardArg + 1].split("/").map(Number) : null;

fs.mkdirSync(dir, { recursive: true });
let applied = {};
if (fs.existsSync(stateFile)) {
  try {
    applied = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  } catch {
    applied = {};
  }
}

const files = fs
  .readdirSync(dir)
  .filter((f) => f.endsWith(".sql"))
  .filter((f) => !f.startsWith("alert_") && !f.startsWith("cleanup"))
  .filter((f) => (only ? f.startsWith(only) : true))
  .filter((f) => (includeFiles ? includeFiles.has(f) : true))
  .sort()
  .filter((_, i) => {
    if (shard) {
      const [idx, n] = shard;
      if (i % n !== idx) return false;
    }
    return i >= fromIdx && i < toIdx;
  });

const total = files.length;
let ok = 0;
let skipped = 0;
let failed = 0;

function run(file) {
  const full = path.join(dir, file);
  return spawnSync(
    process.platform === "win32" ? "npx.cmd" : "npx",
    ["wrangler", "d1", "execute", DB, "--remote", `--file=${full}`, "--json"],
    { cwd: root, encoding: "utf8", timeout: 20 * 60 * 1000, shell: true },
  );
}

for (let i = 0; i < files.length; i += 1) {
  if (i < fromIdx) continue;
  const file = files[i];
  const full = path.join(dir, file);
  const buf = fs.readFileSync(full);
  const size = buf.length;
  const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
  const prev = applied[file];
  if (prev && (prev.sha256 ? prev.sha256 === sha256 : prev.size === size)) {
    skipped += 1;
    continue;
  }
  let success = false;
  let lastErr = "";
  for (let attempt = 1; attempt <= 3 && !success; attempt += 1) {
    const res = run(file);
    const out = `${res.stdout || ""}\n${res.stderr || ""}`;
    if (res.status === 0 && /"success":\s*true/.test(out)) {
      success = true;
    } else {
      const compact = out.replace(/\s+/g, " ").trim();
      lastErr = compact.slice(-280);
      if (attempt < 3) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000);
      }
    }
  }
  if (success) {
    ok += 1;
    applied[file] = { size, sha256, at: new Date().toISOString() };
    fs.writeFileSync(stateFile, JSON.stringify(applied, null, 2));
    console.log(`${new Date().toISOString()} OK ${path.basename(dir)}/${file} (${i + 1}/${total})`);
  } else {
    failed += 1;
    console.log(`${new Date().toISOString()} FAIL ${path.basename(dir)}/${file} ${lastErr}`);
  }
}

console.log(JSON.stringify({ done: true, dir: path.basename(dir), total, ok, skipped, failed }));
