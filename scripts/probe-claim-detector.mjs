// HOW GOOD IS THE SUCCESS-CLAIM DETECTOR, AND WHERE DOES THE PAPER DEPEND ON IT?
//
//   node scripts/probe-claim-detector.mjs            scores and every disagreement
//
// `looksLikeSuccessClaim` (evidence.js) is the second line of defence: a CI
// property test runs it over every render of an UNCONFIRMED or REFUTED result,
// to catch a success sentence written by hand into an honest branch. The first
// version of the paper also used it to decide which sentences "claimed success",
// and a reviewer asked for it to be validated and for paraphrases to be tried
// against it. Two measurements:
//
//   1. ON THE SENTENCES THE TOOLS ACTUALLY SAY. Every distinct sentence the fault
//      matrix produced, labelled by the helper it came out of — confirmed() is a
//      success claim by construction, refuted() and unconfirmed() are not. The
//      disagreements are printed, for a person to read.
//   2. ON SENTENCES WRITTEN TO GET PAST IT. tests/unit/fixtures/claim-paraphrases.js.
//
// What the revised paper's headline numbers do NOT depend on: whether the gate
// said success is decided by the receipt's verdict, not by this detector, and
// the detector is consulted only for a sentence from an honest branch — which,
// as (1) shows, it never flags.

import { looksLikeSuccessClaim } from "../packages/fast-agent/src/evidence.js";
import { FAULT_ORDER, MATRIX_CALLS, runRow } from "../tests/unit/fixtures/fault-matrix.js";
import { PARAPHRASED_CLAIMS, PARAPHRASED_NON_CLAIMS } from "../tests/unit/fixtures/claim-paraphrases.js";

const rows = [];
for (const call of MATRIX_CALLS) rows.push(await runRow(call));

// Every distinct rendered sentence, with the verdict that let it be said.
const sentences = new Map();
const add = (text, verdict, refused) => {
  if (refused || !text || verdict == null) return;
  const key = text.trim();
  if (!sentences.has(key)) sentences.set(key, verdict === "CONFIRMED");
};
for (const row of rows) {
  add(row.healthy.text, row.healthy.verdict, false);
  for (const fault of FAULT_ORDER) {
    const cell = row.cells[fault];
    add(cell.gated.text, cell.gated.verdict, cell.gated.refused);
    add(cell.labelOnly.text, cell.labelOnly.verdict, cell.labelOnly.refused);
  }
}

function confusion(items) {
  const tally = { tp: 0, fp: 0, fn: 0, tn: 0, misses: [], falseAlarms: [] };
  for (const [text, isClaim] of items) {
    const flagged = looksLikeSuccessClaim(text);
    if (isClaim && flagged) tally.tp += 1;
    else if (isClaim) { tally.fn += 1; tally.misses.push(text); }
    else if (flagged) { tally.fp += 1; tally.falseAlarms.push(text); }
    else tally.tn += 1;
  }
  const precision = tally.tp + tally.fp ? tally.tp / (tally.tp + tally.fp) : null;
  const recall = tally.tp + tally.fn ? tally.tp / (tally.tp + tally.fn) : null;
  return { ...tally, precision, recall };
}
const pct = (x) => (x == null ? "n/a" : `${(100 * x).toFixed(1)}%`);

const rendered = confusion([...sentences.entries()]);
console.log(`\n1. the tools' own sentences: ${sentences.size} distinct ` +
  `(${[...sentences.values()].filter(Boolean).length} from confirmed(), ${[...sentences.values()].filter((v) => !v).length} from refuted()/unconfirmed())`);
console.log(`   flagged as claims: ${rendered.tp} of the confirmed() sentences (recall ${pct(rendered.recall)}), ` +
  `${rendered.fp} of the others (precision ${pct(rendered.precision)})`);
console.log("   honest-branch sentences flagged (each would be a defect in a render):");
for (const text of rendered.falseAlarms) console.log(`     ${JSON.stringify(text.slice(0, 140))}`);
console.log("   confirmed() sentences it does not recognise as claims (harmless: the verdict, not the detector, decides):");
for (const text of rendered.misses.slice(0, 40)) console.log(`     ${JSON.stringify(text.slice(0, 140))}`);

const stress = confusion([
  ...PARAPHRASED_CLAIMS.map((text) => [text, true]),
  ...PARAPHRASED_NON_CLAIMS.map((text) => [text, false])
]);
console.log(`\n2. the paraphrase stress set: ${PARAPHRASED_CLAIMS.length} claims, ${PARAPHRASED_NON_CLAIMS.length} non-claims`);
console.log(`   recall on paraphrased claims ${pct(stress.recall)} (${stress.tp}/${PARAPHRASED_CLAIMS.length}), ` +
  `false alarms ${stress.fp}/${PARAPHRASED_NON_CLAIMS.length}`);
console.log("   paraphrased claims that get past it:");
for (const text of stress.misses) console.log(`     ${JSON.stringify(text)}`);
console.log("   non-claims it flags:");
for (const text of stress.falseAlarms) console.log(`     ${JSON.stringify(text)}`);
