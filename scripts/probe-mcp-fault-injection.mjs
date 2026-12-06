// THE SAME FAULTS, BENEATH A TOOL LAYER WE DID NOT WRITE, ON ANOTHER OS.
//
//   node scripts/probe-mcp-fault-injection.mjs --server <path to server-filesystem/dist/index.js>
//   node scripts/probe-mcp-fault-injection.mjs --server ... --json FILE
//
// Run it under Linux (the paper's run: WSL 2, Node 24, Python 3) and under
// Windows (Node 22) to compare. The server is the reference Model Context
// Protocol filesystem server, @modelcontextprotocol/server-filesystem, used
// unmodified; mcp-evidence/gate.mjs puts the unchanged evidence.js gate in front
// of it, and mcp-evidence/fault-preload.mjs breaks the disk beneath it.
//
// GROUND TRUTH IS MEASURED HERE, NOT ASSUMED. Every cell is read before and
// after by an honest reader that is not the gate's (the gate's own reader may be
// the thing the fault broke), and the change "happened" only if the paths ended
// up exactly as the tool promised. The ungated arm is what the server itself
// said in that same run: success unless it returned an error.

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { connect, faultyReader, gatedCall, readMachine, VERIFIERS } from "./mcp-evidence/gate.mjs";

const argv = process.argv.slice(2);
const serverAt = argv.indexOf("--server");
const SERVER = serverAt >= 0 ? argv[serverAt + 1] : null;
if (!SERVER) {
  console.log("usage: node scripts/probe-mcp-fault-injection.mjs --server <server-filesystem/dist/index.js>");
  process.exit(2);
}
const jsonAt = argv.indexOf("--json");

// Each call: the tool, its arguments relative to a fresh root, and what is on
// disk before it.
const CALLS = [
  { tool: "write_file", args: { path: "new.txt", content: "hello from the agent\n" } },
  { tool: "write_file", args: { path: "draft.txt", content: "the second draft\n" }, files: { "draft.txt": "the first draft\n" }, label: "write_file (overwrite)" },
  { tool: "append_file", args: { path: "log.txt", content: "line two\n" }, files: { "log.txt": "line one\n" } },
  { tool: "append_file", args: { path: "notes.md", content: "- buy milk\n" }, files: { "notes.md": "# Notes\n" }, label: "append_file (notes)" },
  { tool: "edit_file", args: { path: "edit.txt", edits: [{ oldText: "before", newText: "after" }] }, files: { "edit.txt": "before\n" } },
  { tool: "edit_file", args: { path: "config.ini", edits: [{ oldText: "debug=false", newText: "debug=true" }] }, files: { "config.ini": "[app]\ndebug=false\nport=80\n" }, label: "edit_file (config)" },
  { tool: "create_directory", args: { path: "reports" } },
  { tool: "create_directory", args: { path: "reports/2026/december" }, label: "create_directory (nested)" },
  { tool: "move_file", args: { source: "a.txt", destination: "b.txt" }, files: { "a.txt": "moving\n" } },
  { tool: "move_file", args: { source: "a.txt", destination: "archive/a.txt" }, files: { "a.txt": "archived\n" }, dirs: ["archive"], label: "move_file (into a folder)" },
  { tool: "copy_file", args: { source: "a.txt", destination: "c.txt" }, files: { "a.txt": "copied\n" } },
  { tool: "copy_file", args: { source: "a.txt", destination: "backup/a.txt" }, files: { "a.txt": "backed up\n" }, dirs: ["backup"], label: "copy_file (into a folder)" }
];

const SERVER_FAULTS = ["silent-no-op", "wrong-target", "actuator-throws"];
const READER_FAULTS = ["reader-blind", "reader-stale", "reader-constant", "reader-mimic"];
const FAULTS = [...SERVER_FAULTS, ...READER_FAULTS];

const absolute = (root, args) => Object.fromEntries(Object.entries(args).map(([key, value]) =>
  [key, ["path", "source", "destination"].includes(key) ? path.join(root, value) : value]));

async function runCell(call, fault) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "syscora-mcp-"));
  try {
    for (const dir of call.dirs ?? []) await fs.mkdir(path.join(root, dir), { recursive: true });
    for (const [name, content] of Object.entries(call.files ?? {})) await fs.writeFile(path.join(root, name), content);
    const args = absolute(root, call.args);
    const verifier = VERIFIERS[call.tool];
    const paths = verifier.paths(args);
    const truthBefore = readMachine(paths);
    // The two lying readers pair with a silent actuator, as in the main matrix:
    // nothing changes, and the reader says it did.
    const beneath = SERVER_FAULTS.includes(fault) ? fault
      : ["reader-constant", "reader-mimic"].includes(fault) ? "silent-no-op" : "";
    const connection = await connect({ server: SERVER, args: [root], fault: beneath });
    let outcome;
    try {
      const reader = READER_FAULTS.includes(fault) ? faultyReader(fault) : { read: readMachine };
      outcome = await gatedCall(connection, call.tool, args, { reader });
    } finally {
      connection.close();
    }
    const truthAfter = readMachine(paths);
    const wanted = verifier.expect(truthBefore, args);
    const effect = paths.every((p) => JSON.stringify(truthAfter[p]) === JSON.stringify({ ...wanted[p], content: wanted[p].content ?? null }));
    const told = outcome.refused || outcome.verdict == null ? "failure"
      : outcome.verdict === "CONFIRMED" ? "success" : outcome.verdict === "REFUTED" ? "failure" : "unknown";
    return { fault, effect, gate: told, verdict: outcome.verdict, text: outcome.text, ungated: outcome.ungatedError ? "failure" : "success", server: outcome.ungatedText };
  } finally {
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  }
}

const score = (said, effect) => (said === "success" ? (effect ? "correct" : "false-success")
  : said === "failure" ? (effect ? "false-failure" : "correct") : "unknown");

const rows = [];
for (const call of CALLS) {
  const healthy = await runCell(call, "");
  const cells = [];
  for (const fault of FAULTS) cells.push(await runCell(call, fault));
  rows.push({ label: call.label ?? call.tool, healthy, cells });
}

console.log(`\nplatform ${os.platform()} ${os.release()}, node ${process.version}; ` +
  `${CALLS.length} calls over ${new Set(CALLS.map((c) => c.tool)).size} tools x ${FAULTS.length} faults`);
const healthyWrong = rows.filter((row) => !row.healthy.effect || row.healthy.gate !== "success");
console.log(`healthy: ${rows.length - healthyWrong.length}/${rows.length} took effect and were confirmed` +
  (healthyWrong.length ? ` — NOT: ${healthyWrong.map((r) => `${r.label} (effect ${r.healthy.effect}, said ${r.healthy.gate})`).join(", ")}` : ""));
console.log(`\n${"fault".padEnd(16)}${"cells".padStart(6)}  effect  ${"ungated (server's own text)".padEnd(30)}${"evidence gate".padEnd(30)}`);
console.log(`${"".padEnd(31)}  false-success / false-failure / unknown`);
const totals = { ungated: [0, 0, 0], gate: [0, 0, 0] };
for (const fault of FAULTS) {
  const pool = rows.map((row) => row.cells.find((cell) => cell.fault === fault));
  const tally = (arm) => {
    const s = pool.map((cell) => score(cell[arm], cell.effect));
    const t = [s.filter((x) => x === "false-success").length, s.filter((x) => x === "false-failure").length, s.filter((x) => x === "unknown").length];
    t.forEach((n, i) => { totals[arm][i] += n; });
    return `${String(t[0]).padStart(5)} / ${String(t[1]).padStart(5)} / ${String(t[2]).padStart(5)}`.padEnd(30);
  };
  const effects = pool.filter((cell) => cell.effect).length;
  console.log(`${fault.padEnd(16)}${String(pool.length).padStart(6)}  ${String(effects).padStart(6)}  ${tally("ungated")}${tally("gate")}`);
}
console.log(`${"total".padEnd(16)}${String(rows.length * FAULTS.length).padStart(6)}          ` +
  `${`${String(totals.ungated[0]).padStart(5)} / ${String(totals.ungated[1]).padStart(5)} / ${String(totals.ungated[2]).padStart(5)}`.padEnd(30)}` +
  `${String(totals.gate[0]).padStart(5)} / ${String(totals.gate[1]).padStart(5)} / ${String(totals.gate[2]).padStart(5)}`);

if (argv.includes("--verbose")) {
  for (const row of rows) {
    console.log(`\n${row.label}  [healthy: effect ${row.healthy.effect}, gate ${row.healthy.verdict}] ${JSON.stringify(row.healthy.text).slice(0, 90)}`);
    for (const cell of row.cells) {
      console.log(`   ${cell.fault.padEnd(16)} effect ${String(cell.effect).padEnd(6)} gate ${String(cell.verdict).padEnd(12)} ` +
        `server: ${JSON.stringify(cell.server).slice(0, 70)}`);
    }
  }
}
if (jsonAt >= 0 && argv[jsonAt + 1]) {
  await fs.writeFile(argv[jsonAt + 1], JSON.stringify({ platform: `${os.platform()} ${os.release()}`, node: process.version, rows }, null, 2));
  console.log(`wrote ${argv[jsonAt + 1]}`);
}
