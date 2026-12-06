// WHAT DOES LOOKING AGAIN COST, ON A REAL MACHINE, UNDER LOAD?
//
//   node scripts/probe-readback-overhead.mjs              15 repetitions per condition
//   node scripts/probe-readback-overhead.mjs --reps 30
//   node scripts/probe-readback-overhead.mjs --json FILE
//
// The receipt costs no tokens and no model call, but every acting tool reads the
// machine back, and that costs wall-clock time. Reviewers asked for that time
// measured, end to end, under more than one configuration. This drives the REAL
// Windows adapter — UI Automation, the window manager, the file system, the
// clipboard, the audio endpoint — and records, from the call ledger in
// provenance.js, how long each tool spent acting and how long it spent reading
// back, under three conditions: the machine idle; every core but one held at
// 100% by busy threads; and twenty extra windows open, which is what makes a
// window list and a UI Automation walk expensive.
//
// IT TOUCHES ONLY WHAT IT CAN PUT BACK. No keystroke and no click is sent, so
// nothing can be typed into a window it did not mean. Its windows are classic
// console windows (conhost.exe) that it opens itself and closes by process id:
// Notepad was the first choice and was dropped, because Windows 11 Notepad
// restores the user's last session into any window it opens. It moves the
// volume by one point and restores it, writes the clipboard and restores it,
// and writes files in a temporary directory that it deletes.

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { Worker } from "node:worker_threads";
import { createRuntime } from "../apps/daemon/src/runtime-factory.js";

const argv = process.argv.slice(2);
const repsAt = argv.indexOf("--reps");
const REPS = repsAt >= 0 ? Number(argv[repsAt + 1]) : 15;
const jsonAt = argv.indexOf("--json");

const ps = (command) => execFileSync("powershell.exe", ["-NoProfile", "-Command", command], { encoding: "utf8" }).trim();
const consoleIds = () => ps("(Get-Process conhost -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 }).Id -join ','")
  .split(",").filter(Boolean).map(Number);
const cpuLoad = () => Number(ps("(Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average"));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const quantile = (values, q) => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
};

const before = consoleIds();

const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "syscora-overhead-"));
const runtime = createRuntime(process.cwd());
const toolset = runtime._ensureToolset(workspace);
const adapter = runtime.adapter;

const savedClipboard = ps("Get-Clipboard -Raw");
const startVolume = await toolset.execute("volume", {});
const level = Number(startVolume.raw?.percent);
const muted = startVolume.raw?.muted === true;

const spawned = [];
const openConsole = (index) => {
  const id = Number(ps(`(Start-Process "$env:WINDIR/System32/conhost.exe" -ArgumentList 'cmd.exe /k title syscora-overhead-${index}' -PassThru).Id`));
  if (Number.isFinite(id)) spawned.push(id);
};

const results = [];
async function measure(condition) {
  const windows = await adapter.listWindows();
  const target = windows.find((entry) => /syscora-overhead-0/.test(String(entry.MainWindowTitle ?? "")));
  const windowId = String(target?.WindowHandle ?? "");
  if (!windowId) throw new Error("the probe's console window is not in the window list");
  const load = cpuLoad();
  console.log(`\n${condition}: ${windows.length} windows, CPU ${load}%`);

  const tools = [
    ["focus", () => ({ windowId })],
    ["window_state", (rep) => ({ windowId, state: rep % 2 === 0 ? "maximize" : "restore" })],
    ["write_file", (rep) => ({ path: path.join(workspace, `file-${condition}-${rep}.txt`), contents: `rep ${rep}\n` })],
    ["clipboard", (rep) => ({ text: `syscora overhead probe ${condition} ${rep}` })],
    ["volume", (rep) => ({ percent: rep % 2 === 0 ? Math.min(100, level + 1) : level })]
  ];
  for (const [tool, argsFor] of tools) {
    for (let rep = 0; rep < REPS; rep += 1) {
      const outcome = await toolset.execute(tool, argsFor(rep));
      results.push({ condition, kind: "tool", name: tool, verdict: outcome.raw?.evidence?.verdict ?? null, ...outcome.timing });
    }
  }
  const readers = [
    ["UIA focused element", () => adapter.focusedElement()],
    ["foreground window", () => adapter.getForegroundWindow()],
    ["window list", () => adapter.listWindows()],
    ["UIA tree (240 elements)", () => adapter.inspectUi({ windowId, maxElements: 240 })]
  ];
  for (const [name, read] of readers) {
    for (let rep = 0; rep < REPS; rep += 1) {
      const started = performance.now();
      await read().catch(() => null);
      results.push({ condition, kind: "reader", name, readMs: performance.now() - started });
    }
  }
  return { condition, windows: windows.length, cpu: load };
}

const conditions = [];
try {
  openConsole(0);
  await sleep(1500);
  // Warm the PowerShell host and UIA once, so the first condition is not charged for start-up.
  await adapter.listWindows();
  await adapter.focusedElement().catch(() => null);

  conditions.push(await measure("idle"));

  const cores = os.cpus().length;
  const burners = Array.from({ length: Math.max(1, cores - 1) }, () =>
    new Worker("const end = Date.now() + 600000; while (Date.now() < end) {}", { eval: true }));
  await sleep(1500);
  try {
    conditions.push(await measure(`cpu-${cores - 1}-of-${cores}-cores`));
  } finally {
    await Promise.all(burners.map((worker) => worker.terminate()));
  }

  for (let index = 1; index <= 20; index += 1) openConsole(index);
  await sleep(1500);
  conditions.push(await measure("20-extra-windows"));
} finally {
  if (spawned.length) ps(`Stop-Process -Id ${spawned.join(",")} -Force -ErrorAction SilentlyContinue`);
  await toolset.execute("volume", { percent: level, ...(muted ? { mute: true } : {}) }).catch(() => null);
  await fs.writeFile(path.join(workspace, "clip.txt"), savedClipboard, "utf8").catch(() => null);
  try { ps(`Set-Clipboard -Value (Get-Content -Raw -LiteralPath '${path.join(workspace, "clip.txt")}')`); } catch {}
  await fs.rm(workspace, { recursive: true, force: true }).catch(() => {});
}

console.log(`\n${"condition".padEnd(26)}${"tool / reader".padEnd(26)}  act ms (med)  read ms (med / p95)  read share of tool  verdicts`);
for (const { condition } of conditions) {
  for (const name of [...new Set(results.filter((r) => r.condition === condition).map((r) => r.name))]) {
    const pool = results.filter((r) => r.condition === condition && r.name === name);
    const read = pool.map((r) => r.readMs);
    if (pool[0].kind === "tool") {
      const share = pool.map((r) => (r.totalMs ? r.readMs / r.totalMs : null));
      const verdicts = [...new Set(pool.map((r) => r.verdict))].join("/");
      console.log(`${condition.padEnd(26)}${name.padEnd(26)}  ${String(Math.round(quantile(pool.map((r) => r.actMs), 0.5))).padStart(10)}` +
        `  ${String(Math.round(quantile(read, 0.5))).padStart(9)} / ${String(Math.round(quantile(read, 0.95))).padStart(5)}` +
        `  ${(100 * quantile(share, 0.5)).toFixed(0).padStart(15)}%  ${verdicts}`);
    } else {
      console.log(`${condition.padEnd(26)}${name.padEnd(26)}  ${"".padStart(10)}  ${String(Math.round(quantile(read, 0.5))).padStart(9)} / ${String(Math.round(quantile(read, 0.95))).padStart(5)}`);
    }
  }
}
console.log(`\nmachine: ${os.cpus().length} logical cores, ${os.cpus()[0]?.model?.trim()}, ${Math.round(os.totalmem() / 2 ** 30)} GB`);
if (jsonAt >= 0 && argv[jsonAt + 1]) {
  await fs.writeFile(argv[jsonAt + 1], JSON.stringify({ conditions, results, reps: REPS }, null, 2));
  console.log(`wrote ${argv[jsonAt + 1]}`);
}
process.exit(0);
