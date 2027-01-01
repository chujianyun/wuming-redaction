// 并行跑全部网页回归：node e2e/run-all.mjs [-j 并发数] [-o 日志目录] [脚本名...]
// 每个脚本用独立端口和临时目录（截图也在里面）；任一失败则退出码为 1。.ego.mjs 需另外手动跑。
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const args = process.argv.slice(2);
const option = (flag, fallback) => {
  const i = args.indexOf(flag);
  return i < 0 ? fallback : args.splice(i, 2)[1];
};
const jobs = Number(option("-j", 4));
const out = path.resolve(option("-o", fs.mkdtempSync(path.join(os.tmpdir(), "wuming-e2e-"))));
const all = fs.readdirSync("e2e").filter((f) => /^verify.*\.mjs$/.test(f) && !f.includes(".ego.")).map((f) => f.slice(0, -4)).sort();
const names = args.length ? args.map((n) => (n.startsWith("verify") ? n : `verify-${n}`)) : all;
const unknown = names.filter((n) => !all.includes(n));
if (unknown.length || !(jobs > 0)) throw new Error(`参数不对：${unknown.join("、") || "-j"}`);
// 有几个脚本读 dist；每次先构建，免得测到旧代码。
execFileSync("node_modules/.bin/vite", ["build", "--logLevel", "error"], { stdio: "inherit" });

const basePort = 20000 + (process.pid % 400) * 100;
const run = (name, i) => new Promise((resolve) => {
  const dir = path.join(out, name);
  fs.mkdirSync(dir, { recursive: true });
  const log = fs.openSync(path.join(out, `${name}.log`), "w");
  const started = Date.now();
  const child = spawn("node", [`e2e/${name}.mjs`], {
    env: { ...process.env, E2E_PORT: String(basePort + i), TMPDIR: dir }, stdio: ["ignore", log, log], detached: true,
  });
  let timedOut = false;
  const stop = () => { try { process.kill(-child.pid, "SIGKILL"); } catch { /* already gone */ } };
  const timer = setTimeout(() => { timedOut = true; stop(); }, 240_000);
  child.on("close", (code) => {
    clearTimeout(timer);
    stop(); // 脚本中断时不留下 Vite
    fs.closeSync(log);
    resolve({ name, ok: code === 0, note: timedOut ? "超时" : `退出码 ${code}`, seconds: Math.round((Date.now() - started) / 1000) });
  });
});

const started = Date.now();
const results = [];
const queue = names.map((name, i) => [name, i]);
await Promise.all(Array.from({ length: jobs }, async () => {
  for (let next; (next = queue.shift()); ) results.push(await run(...next));
}));
results.sort((a, b) => a.name.localeCompare(b.name));
fs.writeFileSync(path.join(out, "summary.txt"), results.map((r) => `${r.ok ? "PASS" : "FAIL"} ${r.name} ${r.seconds}s\n`).join(""));
const bad = results.filter((r) => !r.ok);
for (const r of bad) console.log(`FAIL ${r.name}（${r.note}，${r.seconds}s）`);
console.log(`共 ${results.length}，通过 ${results.length - bad.length}，失败 ${bad.length}，用时 ${Math.round((Date.now() - started) / 1000)}s\n日志：${out}`);
process.exit(bad.length ? 1 : 0);
