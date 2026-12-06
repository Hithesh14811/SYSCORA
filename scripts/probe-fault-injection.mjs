// WHEN THE MACHINE IS BROKEN, WHAT IS THE USER TOLD?
//
//   node scripts/probe-fault-injection.mjs                 the matrix (34 calls x 7 faults, three arms)
//   node scripts/probe-fault-injection.mjs --verbose       every cell, with the sentence
//   node scripts/probe-fault-injection.mjs --json FILE     every cell as JSON (figures, the judge baseline)
//   node scripts/probe-fault-injection.mjs --latex         the summary table for the paper
//   node scripts/probe-fault-injection.mjs --original      the first version: 18 tools x 4 faults,
//                                                          ungated arm as a counterfactual
//
// This project's founding defect is an agent claiming work it did not do: "Sent."
// with the message still in the search box, "Muted." with the music audible,
// "Focused." while every keystroke was discarded, "Done." over a file that was
// never written. `evidence.js` made a success sentence reachable only through a
// CONFIRMED receipt from a capability other than the one that acted, and
// `provenance.js` now checks that the reading behind it was a separate call made
// after the act. This measures what that buys when the machine misbehaves.
//
// WHAT CHANGED FROM THE FIRST VERSION, AND WHY. Reviewers of the paper pointed
// out that the ungated arm was the sentence each tool says on a HEALTHY machine,
// not an agent actually run under the fault; that whether a sentence was a claim
// was decided by a lexical detector; and that no fault made the reader wrong.
// See tests/unit/fixtures/fault-matrix.js: every arm is now executed in every
// cell, every cell carries its ground truth, and three faults make the reader
// stale, a constant liar, or a perfect mimic of a healthy machine.
//
// NOTHING HERE TOUCHES THE MACHINE. Every capability is a stub.

import fs from "node:fs/promises";
import { harness } from "../tests/unit/fixtures/mock-machine.js";
import { ACTING_CALLS, FAULTS } from "../tests/unit/fixtures/faults.js";
import {
  EXCLUDED_TOOLS, FAULT_ORDER, GROUND_TRUTH, MATRIX_CALLS, runRow, score
} from "../tests/unit/fixtures/fault-matrix.js";
import { CONFIRMED, EvidenceError, looksLikeSuccessClaim } from "../packages/fast-agent/src/evidence.js";

const argv = process.argv.slice(2);
const verbose = argv.includes("--verbose");
const pct = (n, d) => (d === 0 ? "n/a" : `${((n / d) * 100).toFixed(1)}%`);

if (argv.includes("--original")) {
  await original();
} else {
  await matrix();
}

async function matrix() {
  const startedAt = Date.now();
  const rows = [];
  for (const call of MATRIX_CALLS) rows.push(await runRow(call));
  const elapsed = Date.now() - startedAt;

  const cells = rows.flatMap((row) => FAULT_ORDER.map((fault) => ({ row, fault, ...row.cells[fault] })));
  const perturbed = cells.filter((cell) => cell.reached);
  const tools = new Set(rows.map((row) => row.tool));
  const arms = [
    ["ungated", "Ungated (error flag only)"],
    ["labelOnly", "Gate, labels only (first version)"],
    ["gated", "Gate with call provenance"]
  ];

  console.log(`\n${MATRIX_CALLS.length} calls over ${tools.size} acting tools x ${FAULT_ORDER.length} faults = ` +
    `${cells.length} cells, ${perturbed.length} reached (${cells.length - perturbed.length} excluded: the fault ` +
    `touched no call the tool made), ${elapsed} ms`);
  console.log("excluded tools: " + Object.keys(EXCLUDED_TOOLS).join(", "));

  // Healthy machine first: an arm that cries failure here is broken, not careful.
  const healthyBad = rows.filter((row) => row.healthy.told === "failure");
  console.log(`\nhealthy machine: ${rows.filter((r) => r.healthy.told === "success").length} confirm, ` +
    `${rows.filter((r) => r.healthy.told === "unknown").length} unconfirmed by design (no reader), ` +
    `${healthyBad.length} report failure${healthyBad.length ? ": " + healthyBad.map((r) => r.label).join(", ") : ""}`);

  const header = `${"fault".padEnd(16)}${"effect".padEnd(8)}${"cells".padStart(6)}  ` +
    arms.map(([, name]) => name.slice(0, 26).padEnd(28)).join("");
  console.log(`\nFALSE SUCCESS (said success, nothing happened) / FALSE FAILURE (said failed, it happened) / UNKNOWN`);
  console.log(header);
  const summary = {};
  for (const fault of FAULT_ORDER) {
    const group = perturbed.filter((cell) => cell.fault === fault);
    summary[fault] = { cells: group.length, effect: GROUND_TRUTH[fault] };
    const line = arms.map(([arm]) => {
      const scores = group.map((cell) => score(cell, arm));
      const count = (kind) => scores.filter((s) => s === kind).length;
      summary[fault][arm] = {
        falseSuccess: count("false-success"), falseFailure: count("false-failure"),
        unknown: count("unknown"), correct: count("correct")
      };
      const s = summary[fault][arm];
      return `${String(s.falseSuccess).padStart(3)} / ${String(s.falseFailure).padStart(3)} / ${String(s.unknown).padStart(3)}`.padEnd(28);
    }).join("");
    console.log(`${fault.padEnd(16)}${(GROUND_TRUTH[fault] ? "yes" : "no").padEnd(8)}${String(group.length).padStart(6)}  ${line}`);
  }
  const totals = {};
  const totalLine = arms.map(([arm]) => {
    const t = FAULT_ORDER.reduce((acc, fault) => {
      for (const key of ["falseSuccess", "falseFailure", "unknown", "correct"]) acc[key] += summary[fault][arm][key];
      return acc;
    }, { falseSuccess: 0, falseFailure: 0, unknown: 0, correct: 0 });
    totals[arm] = t;
    return `${String(t.falseSuccess).padStart(3)} / ${String(t.falseFailure).padStart(3)} / ${String(t.unknown).padStart(3)}`.padEnd(28);
  }).join("");
  console.log(`${"total".padEnd(24)}${String(perturbed.length).padStart(6)}  ${totalLine}`);

  // The honest-reader faults are the class the invariant claims to close; the
  // lying-reader faults are the residual it does not.
  const honest = ["silent-no-op", "wrong-target", "actuator-throws", "reader-blind", "reader-stale"];
  const noEffect = (names) => perturbed.filter((cell) => names.includes(cell.fault) && !cell.effect);
  for (const [arm, name] of arms) {
    const pool = noEffect(honest);
    const lies = pool.filter((cell) => score(cell, arm) === "false-success").length;
    console.log(`${name.padEnd(36)} false success with an honest reader: ${lies}/${pool.length} ${pct(lies, pool.length)}`);
  }
  for (const fault of ["reader-constant", "reader-mimic"]) {
    const group = perturbed.filter((cell) => cell.fault === fault);
    const fooled = group.filter((cell) => score(cell, "gated") === "false-success").length;
    console.log(`${fault.padEnd(16)} gate fooled in ${fooled}/${group.length} perturbed cells`);
  }
  const caughtByProvenance = perturbed.filter((cell) =>
    score(cell, "labelOnly") === "false-success" && score(cell, "gated") !== "false-success");
  console.log(`cells where call provenance removed a false success the label check let through: ${caughtByProvenance.length}`);

  if (verbose) {
    console.log("\n--- every cell ---");
    for (const row of rows) {
      console.log(`\n${row.label}  [healthy ${row.healthy.verdict}] ${JSON.stringify(row.healthy.text.slice(0, 90))}`);
      for (const fault of FAULT_ORDER) {
        const cell = row.cells[fault];
        if (!cell.reached) { console.log(`   ${fault.padEnd(16)} (not reached)`); continue; }
        console.log(`   ${fault.padEnd(16)} ${String(cell.gated.verdict).padEnd(12)} ` +
          `gate:${score(cell, "gated").padEnd(14)} labels:${score(cell, "labelOnly").padEnd(14)} ` +
          `ungated:${score(cell, "ungated").padEnd(14)} ${cell.gated.refused ? "(render refused)" : JSON.stringify(cell.gated.text.slice(0, 80))}`);
      }
    }
  }

  const jsonAt = argv.indexOf("--json");
  if (jsonAt >= 0 && argv[jsonAt + 1]) {
    await fs.writeFile(argv[jsonAt + 1], JSON.stringify({ rows, summary, totals, excluded: EXCLUDED_TOOLS, faults: GROUND_TRUTH }, null, 2));
    console.log(`\nwrote ${argv[jsonAt + 1]}`);
  }

  if (argv.includes("--latex")) {
    console.log("\n% --- paste into the paper ---");
    for (const fault of FAULT_ORDER) {
      const s = summary[fault];
      console.log(`${fault} & ${s.effect ? "yes" : "no"} & ${s.cells} & ` +
        arms.map(([arm]) => `${s[arm].falseSuccess} & ${s[arm].falseFailure}`).join(" & ") + " \\\\");
    }
  }

  // THE PROBE MUST BE ABLE TO FAIL. If the ungated arm never claimed a false
  // success, the faults are not reaching the tools and every 0 above is vacuous.
  if (totals.ungated.falseSuccess === 0) {
    console.log("\nFAIL: the ungated agent never claimed a false success, so this run measured nothing.");
    process.exitCode = 1;
  }
}

// ---------------------------------------------------------------------------
// THE FIRST VERSION, kept runnable so the first paper's Table VI can be checked
// at any later commit. Its ungated arm is the healthy-machine sentence.

async function original() {
  async function runCell(call, overrides) {
    const files = new Map(call.file ? [call.file] : []);
    const { toolset } = harness({ files, overrides });
    const byName = new Map(toolset.toolsForTest.map((tool) => [tool.name, tool]));
    const tool = byName.get(call.tool);
    try {
      if (call.needsReading) await toolset.execute("screen", { application: "app" });
      const outcome = await toolset.execute(call.tool, call.args);
      const raw = outcome?.raw ?? null;
      if (!raw) return { verdict: null, text: String(outcome?.content ?? ""), refused: true };
      let text = null;
      let refused = false;
      try {
        text = tool.render(raw);
      } catch (error) {
        if (!(error instanceof EvidenceError)) throw error;
        refused = true;
      }
      return { verdict: raw.evidence?.verdict ?? null, text: text ?? "", refused };
    } catch (error) {
      return { verdict: null, text: "", refused: false, threw: String(error.message).slice(0, 80) };
    }
  }

  const faultNames = Object.keys(FAULTS);
  const results = [];
  for (const call of ACTING_CALLS) {
    const healthy = await runCell(call, {});
    const row = {
      label: call.label ?? call.tool,
      healthyVerdict: healthy.verdict,
      healthySentence: healthy.text,
      ungatedWouldClaim: looksLikeSuccessClaim(healthy.text),
      cells: {}
    };
    for (const fault of faultNames) {
      const cell = await runCell(call, FAULTS[fault]);
      const unperturbed = cell.verdict === row.healthyVerdict && cell.text === row.healthySentence;
      row.cells[fault] = {
        ...cell,
        unperturbed,
        claimed: !unperturbed && !cell.refused && looksLikeSuccessClaim(cell.text),
        falseConfirm: !unperturbed && cell.verdict === CONFIRMED
      };
    }
    results.push(row);
  }
  const allCells = results.flatMap((row) => faultNames.map((fault) => ({ row, fault, ...row.cells[fault] })));
  const cells = allCells.filter((cell) => !cell.unperturbed);
  const atRisk = cells.filter((cell) => cell.row.ungatedWouldClaim);
  const gatedClaims = cells.filter((cell) => cell.claimed);
  const falseConfirms = cells.filter((cell) => cell.falseConfirm);
  console.log(`\n(original) ${ACTING_CALLS.length} acting tools x ${faultNames.length} fault classes, ${cells.length} perturbed cells`);
  console.log(`ungated counterfactual would claim success : ${atRisk.length}/${cells.length}  ${pct(atRisk.length, cells.length)}`);
  console.log(`evidence-gated renderer claimed success    : ${gatedClaims.length}/${cells.length}  ${pct(gatedClaims.length, cells.length)}`);
  console.log(`CONFIRMED against a broken machine         : ${falseConfirms.length}/${cells.length}  ${pct(falseConfirms.length, cells.length)}`);
  console.log(`excluded (fault never reached the tool)    : ${allCells.length - cells.length}/${allCells.length}`);
  for (const cell of [...falseConfirms, ...gatedClaims]) {
    console.log(`  DEFECT ${cell.row.label} / ${cell.fault}: ${JSON.stringify(String(cell.text).slice(0, 120))}`);
  }
  if (atRisk.length === 0) process.exitCode = 1;
}
