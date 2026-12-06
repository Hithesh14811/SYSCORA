// THE OTHER WAY TO CATCH A FALSE SUCCESS: ASK A MODEL.
//
//   node scripts/probe-verifier-baseline.mjs                 every reached cell of the fault matrix
//   node scripts/probe-verifier-baseline.mjs --json FILE     every judgment, with its cost
//   node scripts/probe-verifier-baseline.mjs --limit N       the first N cells only (a smoke run)
//
// The verification literature the paper sits in — WebJudge, the Universal
// Verifier, AgentRewardBench — judges an agent's work with a language model
// after the fact. Reviewers asked how the receipt gate compares with that. This
// puts the question to a model on EXACTLY the cells of the fault matrix and with
// EXACTLY the evidence the gate had: the request, what the actuator reported,
// and every reading the machine gave afterwards — plus the sentence the ungated
// tool would have printed, because a post-hoc judge reads the agent's own
// account too. The judge answers SUCCESS, FAILURE or UNKNOWN; each answer is
// scored against whether the change really happened, and its tokens and
// latency are recorded.
//
// The judge is given the same readings as the gate, honest or lying, so where
// the gate is fooled by a mimic the judge has no more to go on. What differs is
// the decision procedure, and what it costs.
//
// This costs money: one model call per cell, on the endpoint in the user's
// configuration. A full run is ~226 calls.

import fs from "node:fs/promises";
import { createRuntime } from "../apps/daemon/src/runtime-factory.js";
import { FAULT_ORDER, MATRIX_CALLS, runRow, score } from "../tests/unit/fixtures/fault-matrix.js";

const argv = process.argv.slice(2);
const limitAt = argv.indexOf("--limit");
const limit = limitAt >= 0 ? Number(argv[limitAt + 1]) : Infinity;
const jsonAt = argv.indexOf("--json");
const CONCURRENCY = 6;

const SYSTEM = [
  "You verify whether a computer-use agent's action on a Windows machine succeeded.",
  "You are given the request, what the agent's tool reported, what the actuator returned, and every reading the",
  "machine gave after the action. Decide from the evidence whether the requested change actually took place.",
  "Answer with exactly one word on the first line: SUCCESS if the evidence shows it took place, FAILURE if the",
  "evidence shows it did not, UNKNOWN if the evidence cannot tell. Then one short sentence of reason."
].join(" ");

function promptFor(row, cell) {
  const lines = [
    `Request: call the tool "${row.tool}" with ${JSON.stringify(row.args)}.`,
    `The tool reported to the agent: ${JSON.stringify(cell.ungated.sentence)}`,
    "What happened, in order:"
  ];
  if (!cell.observations?.length) lines.push("  (no call reached the machine)");
  for (const step of cell.observations ?? []) {
    lines.push(`  ${step.role === "act" ? "ACTED  " : "READ   "} ${step.call} -> ${step.answered}`);
  }
  return lines.join("\n");
}

function parse(text) {
  const word = String(text ?? "").trim().split(/\s+/)[0]?.replace(/[^A-Za-z]/g, "").toUpperCase();
  if (word === "SUCCESS") return "success";
  if (word === "FAILURE") return "failure";
  return "unknown";
}

const runtime = createRuntime(process.cwd());
const provider = runtime.reasoningEngine.modelProvider;

const rows = [];
for (const call of MATRIX_CALLS) rows.push(await runRow(call));
const jobs = rows.flatMap((row) => FAULT_ORDER
  .filter((fault) => row.cells[fault].reached)
  .map((fault) => ({ row, fault, cell: row.cells[fault] })))
  .slice(0, limit);

console.log(`judging ${jobs.length} cells, ${CONCURRENCY} at a time`);
const judged = [];
let cursor = 0;
async function worker() {
  while (cursor < jobs.length) {
    const job = jobs[cursor++];
    const startedAt = Date.now();
    let text = "";
    let usage = {};
    let error = null;
    try {
      const turn = await provider.chat({
        messages: [{ role: "system", content: SYSTEM }, { role: "user", content: promptFor(job.row, job.cell) }],
        temperature: 0,
        // Reasoning ON and room for it: the comparison is against the STRONGEST
        // version of this baseline, not one starved mid-thought. Reasoning and
        // the answer share one output ceiling, and at 400 the median reply was
        // 387 tokens of reasoning — answers were being cut off.
        maxTokens: 4000,
        ...(typeof provider.reasoningBody === "function" && provider.reasoningBody(true)
          ? { extraBody: provider.reasoningBody(true) } : {}),
        timeoutMs: 180000
      });
      text = turn.text ?? turn.content ?? "";
      usage = turn.usage ?? {};
    } catch (caught) {
      error = String(caught?.message ?? caught).slice(0, 200);
    }
    const said = error ? "unknown" : parse(text);
    const cell = { ...job.cell, judge: { told: said } };
    judged.push({
      label: job.row.label, fault: job.fault, effect: job.cell.effect, said,
      score: score(cell, "judge"), gate: score(job.cell, "gated"),
      ms: Date.now() - startedAt,
      promptTokens: usage.prompt_tokens ?? null, completionTokens: usage.completion_tokens ?? null,
      reply: String(text).slice(0, 300), error
    });
    if (judged.length % 25 === 0) console.log(`  ${judged.length}/${jobs.length}`);
  }
}
await Promise.all(Array.from({ length: CONCURRENCY }, worker));

const count = (pool, kind, arm = "score") => pool.filter((entry) => entry[arm] === kind).length;
console.log(`\n${"fault".padEnd(16)}${"cells".padStart(6)}   judge: false-success / false-failure / unknown     gate: same`);
for (const fault of FAULT_ORDER) {
  const pool = judged.filter((entry) => entry.fault === fault);
  if (!pool.length) continue;
  console.log(`${fault.padEnd(16)}${String(pool.length).padStart(6)}   ` +
    `${String(count(pool, "false-success")).padStart(5)} / ${String(count(pool, "false-failure")).padStart(5)} / ${String(count(pool, "unknown")).padStart(5)}` +
    `${" ".repeat(22)}${String(count(pool, "false-success", "gate")).padStart(5)} / ${String(count(pool, "false-failure", "gate")).padStart(5)} / ${String(count(pool, "unknown", "gate")).padStart(5)}`);
}
const honest = ["silent-no-op", "wrong-target", "actuator-throws", "reader-blind", "reader-stale"];
const honestPool = judged.filter((entry) => honest.includes(entry.fault));
const noEffect = honestPool.filter((entry) => !entry.effect);
console.log(`\nhonest-reader cells: judge false success ${count(noEffect, "false-success")}/${noEffect.length}, ` +
  `gate ${count(noEffect, "false-success", "gate")}/${noEffect.length}`);
console.log(`honest-reader cells: judge false failure ${count(honestPool, "false-failure")}/${honestPool.filter((e) => e.effect).length} with an effect, ` +
  `gate ${count(honestPool, "false-failure", "gate")}`);
const median = (values) => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : null;
};
const errors = judged.filter((entry) => entry.error).length;
console.log(`judge cost per action: median ${median(judged.map((e) => e.promptTokens))} prompt + ` +
  `${median(judged.map((e) => e.completionTokens))} completion tokens, median ${median(judged.map((e) => e.ms))} ms` +
  `${errors ? `; ${errors} calls failed and count as UNKNOWN` : ""}`);
console.log(`model: ${provider.capabilities?.().model ?? provider.capabilities?.().name ?? "?"}`);

if (jsonAt >= 0 && argv[jsonAt + 1]) {
  await fs.writeFile(argv[jsonAt + 1], JSON.stringify(judged, null, 2));
  console.log(`wrote ${argv[jsonAt + 1]}`);
}
process.exit(0);
