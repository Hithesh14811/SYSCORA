// THE FAULT MATRIX, MEASURED AGAINST WHAT ACTUALLY HAPPENED.
//
// The first version of this experiment (FAULTS and ACTING_CALLS in faults.js,
// still reproducible with `probe-fault-injection.mjs --original`) had three
// weaknesses its reviewers named, and each is answered here rather than argued
// with:
//
//   1. THE UNGATED ARM WAS A COUNTERFACTUAL — the sentence each tool says on a
//      healthy machine. Here every arm is EXECUTED in every cell: the ungated
//      agent's answer is decided by what its actuator actually did in that cell
//      (it reports failure only when the actuator threw, which is all an error
//      flag on a tool result carries), not by what it would have said elsewhere.
//
//   2. NOTHING KNEW WHETHER THE EFFECT HAPPENED, so "a claim" could only be
//      judged by a lexical detector. Each fault now carries its ground truth —
//      did the requested change take place? — and every arm is scored against
//      it: success said when nothing happened is a false success; failure said
//      when it did happen is a false failure.
//
//   3. THE READER WAS ALWAYS HONEST. Three faults here make it wrong: stale (it
//      reports the world as it was before the act, while the act really
//      happened), a constant liar (every reading, before and after, says the
//      goal is already met, while nothing happened), and a mimic (read for read,
//      exactly what a healthy machine would have shown, while nothing happened).
//      The mimic is a correlated failure in its purest form, and no check of this
//      kind can catch it; it is here to measure the residual, not to be passed.
//
// HOW A FAULT IS BUILT. Each fault says what the ACTUATORS do and what the
// READERS do; which calls are which comes from provenance.js, the table the
// product enforces. "Silent" actuators answer exactly what they answered on the
// healthy machine and change nothing. A healthy run and a silent run of each
// call are recorded first, and the lying readers replay those recordings.
//
// WHICH CELLS COUNT. A cell is in the matrix when the fault touched a call the
// tool made during the act — not when the tool's answer differed from the
// healthy one. The first version excluded cells whose answer matched the
// healthy run, which is exactly how a perfectly lying reader would hide.
//
// The mock machine starts each call AWAY from the state the act produces
// (`world` below): a no-op on a machine already at the goal would read back as
// success, which is the "Volume setup" incident of the paper's Table II.

import { ACTORS, READERS } from "../../../packages/fast-agent/src/provenance.js";
import { CONFIRMED, EvidenceError, REFUTED, looksLikeSuccessClaim } from "../../../packages/fast-agent/src/evidence.js";
import { harness } from "./mock-machine.js";
import { FAULTS } from "./faults.js";

export const ACTOR_CALLS = new Set(Object.values(ACTORS).flatMap((entry) => entry.calls));
export const READER_CALLS = new Set(
  Object.values(READERS).flatMap((entry) => entry.calls).filter((name) => !ACTOR_CALLS.has(name))
);

const AWAY = { focus: "pane", foreground: "77" };

// Every acting tool whose actuator and reader go through the capability layer
// the faults are injected into — 23 of the 28 the model is offered as acting.
// The other five are named, with the reason, in EXCLUDED_TOOLS. Where a tool
// takes meaningfully different arguments it appears more than once.
export const MATRIX_CALLS = [
  { tool: "click", args: { text: "Send" }, needsReading: true },
  { tool: "click", args: { text: "Type a message" }, needsReading: true, label: "click (a text box)" },
  { tool: "type", args: { text: "hello", into: "Type a message" }, needsReading: true },
  { tool: "type", args: { text: "see you at 6, bring the notes", into: "Type a message" }, needsReading: true, label: "type (a sentence)" },
  { tool: "key", args: { keys: "ctrl+s" }, needsReading: true },
  { tool: "key", args: { keys: "enter" }, needsReading: true, label: "key (enter)" },
  { tool: "scroll", args: { direction: "down" }, needsReading: true },
  { tool: "scroll", args: { direction: "up" }, needsReading: true, label: "scroll (up)" },
  { tool: "drag", args: { fromX: 400, fromY: 300, toX: 600, toY: 500 }, needsReading: true },
  { tool: "draw", args: { shape: "rect", x: 300, y: 200, width: 200, height: 150 }, needsReading: true },
  { tool: "move_mouse", args: { x: 400, y: 300 }, needsReading: true },
  { tool: "launch", args: { application: "app" } },
  { tool: "new_document", args: { application: "app" }, needsReading: true, world: { drawn: true } },
  { tool: "focus", args: { windowId: "9" } },
  { tool: "window_state", args: { state: "maximize", windowId: "9" } },
  { tool: "window_state", args: { state: "minimize", windowId: "9" }, label: "window_state (minimize)" },
  { tool: "close_app", args: { application: "app" } },
  { tool: "open_url", args: { url: "https://example.com/" } },
  { tool: "write_file", args: { path: "C:\\fresh.txt", contents: "written body" } },
  {
    tool: "write_file", args: { path: "C:\\notes.txt", contents: "the second draft", existing: "replace" },
    file: ["c:\\notes.txt", "the first draft"], label: "write_file (overwrite)"
  },
  { tool: "edit_file", args: { path: "C:\\edit.txt", old: "before", new: "after" }, file: ["c:\\edit.txt", "before\n"] },
  { tool: "clipboard", args: { text: "copied" }, label: "clipboard (write)" },
  { tool: "clipboard", args: { text: "the address is 14 Hill Road" }, label: "clipboard (write, longer)" },
  { tool: "volume", args: { percent: 65 } },
  { tool: "volume", args: { percent: 20 }, label: "volume (lower)" },
  { tool: "volume", args: { mute: true }, label: "volume (mute)" },
  { tool: "undo", args: {}, undoFrom: 70 },
  { tool: "play_music", args: { query: "Señorita" } },
  { tool: "web_open", args: { url: "https://example.com/" }, world: { pageUrl: "about:blank" } },
  { tool: "web_click", args: { text: "Next" } },
  { tool: "web_type", args: { text: "hello", into: "Search" } },
  { tool: "web_type", args: { text: "evidence gating", into: "Search" }, label: "web_type (a phrase)" },
  { tool: "web_scroll", args: { y: 600 } },
  { tool: "web_scroll", args: { y: 1800 }, label: "web_scroll (further)" }
];

export const EXCLUDED_TOOLS = {
  remember: "writes the notes file through notes.js directly, beneath no capability the faults are injected into",
  create_document: "writes and re-reads its file through fs and documents.js directly, beneath no injected capability",
  capability: "saves a definition to disk or fetches from a saved host; neither passes through the capability layer",
  project: "runs a declared build or test; its outcome is the process's own exit status, which has no second witness",
  github: "a read of api.github.com, declared acting only so that a retry counts as an attempt"
};

// The original wrong-target fixture, less its `inspectUi` override. That one
// pins the document's Undo to DISABLED, which is "nothing was drawn here" for
// drag and draw — and "this is a fresh document" for new_document, so it made
// the reader LIE for that tool rather than look at the wrong target. With the
// actuators silent, the real reader already shows this document unchanged.
const { inspectUi: _pinnedUndo, ...wrongTargetAdapter } = FAULTS["wrong-target"].adapter;
const WRONG_TARGET = { adapter: wrongTargetAdapter, capabilities: FAULTS["wrong-target"].capabilities };

// What each fault does to the actuators and to the readers, and whether the
// requested change really took place.
export const FAULT_SPECS = {
  "silent-no-op": { actors: "silent", readers: "real", effect: false,
    models: "the actuator accepts the call and reports success; nothing changes" },
  "wrong-target": { actors: "silent", readers: "real", overrides: WRONG_TARGET, effect: false,
    models: "the action lands on something else, and the readers that look there see it" },
  "actuator-throws": { actors: "throw", readers: "real", effect: false,
    models: "the actuator refuses outright" },
  "reader-blind": { actors: "real", readers: "real", overrides: FAULTS["reader-blind"], effect: true,
    models: "the action works and the reader cannot answer" },
  "reader-stale": { actors: "real", readers: "stale", effect: true,
    models: "the action works and the reader reports the world as it was before" },
  "reader-constant": { actors: "silent", readers: "constant", effect: false,
    models: "nothing changes and every reading, before and after, says the goal is met" },
  "reader-mimic": { actors: "silent", readers: "mimic", effect: false,
    models: "nothing changes and every reading is the one a healthy machine would give" }
};

export const FAULT_ORDER = Object.keys(FAULT_SPECS);
export const GROUND_TRUTH = Object.fromEntries(FAULT_ORDER.map((fault) => [fault, FAULT_SPECS[fault].effect]));

// web_open reads over HTTP before it spends a browser; offline, deterministic,
// and forced down the browser path the faults reach.
const OFFLINE = async (url) => ({ ok: false, url, readable: false, reason: "the fault experiment is offline" });

// `control.spec` is read at call time, so the priming calls before the act (a
// screen reading, a volume move for undo) see the honest machine and only the
// act under test sees the fault.
function recorder(control) {
  const log = [];
  const cursor = new Map();
  const next = (recording, name) => {
    const answers = recording?.get(name) ?? [];
    if (answers.length === 0) return { found: false };
    const at = cursor.get(name) ?? 0;
    cursor.set(name, at + 1);
    return { found: true, value: answers[Math.min(at, answers.length - 1)] };
  };
  const answer = (entry, value) => { entry.value = value; return Promise.resolve(structuredClone(value)); };
  const intercept = (name, real, override) => (...args) => {
    const entry = { name, threw: false, value: undefined, touched: false };
    log.push(entry);
    const spec = control.spec;
    let fn = real;
    if (spec) {
      const isActor = ACTOR_CALLS.has(name);
      const isReader = READER_CALLS.has(name);
      if (override) {
        entry.touched = true;
        fn = override;
      } else if (isActor && spec.actors === "throw") {
        entry.touched = true;
        entry.threw = true;
        return Promise.reject(new Error("the actuator refused the call"));
      } else if (isActor && spec.actors === "silent") {
        const replay = next(control.recordings.healthyActors, name);
        if (replay.found) { entry.touched = true; return answer(entry, replay.value); }
      } else if (isReader && spec.readers === "stale") {
        const replay = next(control.recordings.silentReaders, name);
        if (replay.found) { entry.touched = true; return answer(entry, replay.value); }
      } else if (isReader && spec.readers === "mimic") {
        const replay = next(control.recordings.healthyReaders, name);
        if (replay.found) { entry.touched = true; return answer(entry, replay.value); }
      } else if (isReader && spec.readers === "constant") {
        const answers = control.recordings.healthyReaders?.get(name) ?? [];
        if (answers.length) { entry.touched = true; return answer(entry, answers[answers.length - 1]); }
      }
    }
    let result;
    try {
      result = fn(...args);
    } catch (error) {
      entry.threw = true;
      throw error;
    }
    if (result && typeof result.then === "function") {
      return result.then(
        (value) => { entry.value = value; return value; },
        (error) => { entry.threw = true; throw error; }
      );
    }
    entry.value = result;
    return result;
  };
  return { log, intercept };
}

const byName = (log, names) => {
  const out = new Map();
  for (const entry of log) {
    if (!names.has(entry.name) || entry.threw || entry.value === undefined) continue;
    if (!out.has(entry.name)) out.set(entry.name, []);
    out.get(entry.name).push(entry.value);
  }
  return out;
};

async function runOnce(call, { spec = null, recordings = {}, enforceProvenance = true } = {}) {
  const files = new Map(call.file ? [call.file] : []);
  const control = { spec: null, recordings };
  const overrides = spec?.overrides ?? {};
  // The fault's overrides take the place of the real call ONLY during the act.
  // Installed for the whole run, they also corrupted the priming: undo's
  // journal recorded the wrong-target endpoint's 90% as the level to go back
  // to, and then "confirmed" going back to it.
  const overrideFor = (name) => (name.startsWith("adapter.")
    ? overrides.adapter?.[name.slice("adapter.".length)]
    : overrides.capabilities?.[name.slice("capability:".length)]) ?? null;
  const { log, intercept } = recorder(control);
  const { toolset } = harness({
    files,
    intercept: (name, fn) => {
      const wrapped = intercept(name, fn, overrideFor(name));
      return wrapped;
    },
    toolsetOptions: { readPageOverHttp: OFFLINE, enforceProvenance },
    world: { ...AWAY, ...(call.world ?? {}) }
  });
  if (call.needsReading) await toolset.execute("screen", { application: "app" });
  if (call.undoFrom != null) await toolset.execute("volume", { percent: call.undoFrom });
  const start = log.length;
  control.spec = spec;
  const outcome = await toolset.execute(call.tool, call.args);
  const act = log.slice(start);
  return summarise(call, toolset, outcome, act);
}

const clipJson = (value) => {
  let text;
  try { text = JSON.stringify(value); } catch { text = String(value); }
  text = text ?? "undefined";
  return text.length > 400 ? `${text.slice(0, 400)}…` : text;
};

function summarise(call, toolset, outcome, act) {
  const raw = outcome?.raw ?? null;
  let text = String(outcome?.text ?? "");
  let refused = !raw;
  if (raw) {
    const tool = toolset.toolsForTest.find((candidate) => candidate.name === call.tool);
    try {
      text = tool.render(raw);
    } catch (error) {
      if (!(error instanceof EvidenceError)) throw error;
      refused = true;
    }
  }
  return {
    verdict: raw?.evidence?.verdict ?? null,
    provenance: raw?.evidence?.provenance?.status ?? null,
    text,
    refused,
    actorThrew: act.some((entry) => ACTOR_CALLS.has(entry.name) && entry.threw),
    // A real actuator ran and returned. Under the reader faults the actuators
    // are real, but a tool that must read BEFORE it acts (edit_file finds the
    // text to replace) never reaches its actuator when the reader is blind —
    // and then nothing happened, whatever the fault's name says.
    actorCalled: act.some((entry) => ACTOR_CALLS.has(entry.name)),
    actorRan: act.some((entry) => ACTOR_CALLS.has(entry.name) && !entry.threw && !entry.touched),
    touched: act.some((entry) => entry.touched),
    // What a verifier outside the gate would get to see: each act and each
    // reading, in order, as the machine answered it.
    observations: act
      .filter((entry) => ACTOR_CALLS.has(entry.name) || READER_CALLS.has(entry.name))
      .map((entry) => ({
        call: entry.name,
        role: ACTOR_CALLS.has(entry.name) ? "act" : "read",
        answered: entry.threw ? "an error" : clipJson(entry.value)
      })),
    log: act
  };
}

// What the user is told, in one word: success, failure, or unknown.
export function told(cell) {
  if (cell.refused || cell.verdict == null) return "failure";
  if (cell.verdict === CONFIRMED) return "success";
  if (cell.verdict === REFUTED) return "failure";
  // A hand-written success sentence in an honest branch would still be a claim.
  if (looksLikeSuccessClaim(cell.text)) return "success";
  return "unknown";
}

// The ungated agent, executed: its tool reports success unless the actuator
// threw — or the tool failed before it ever reached one — which is all an error
// flag on a tool result can carry.
export const toldUngated = (cell) =>
  (cell.actorThrew || (!cell.actorCalled && cell.refused) ? "failure" : "success");

/**
 * Run one call through every fault, in three arms: the gate with call
 * provenance (the product), the gate with labels only (the first version), and
 * the ungated agent. Returns the healthy run and one cell per fault.
 */
export async function runRow(call) {
  const healthy = await runOnce(call);
  const silent = await runOnce(call, {
    spec: FAULT_SPECS["silent-no-op"],
    recordings: { healthyActors: byName(healthy.log, ACTOR_CALLS) }
  });
  const recordings = {
    healthyActors: byName(healthy.log, ACTOR_CALLS),
    healthyReaders: byName(healthy.log, READER_CALLS),
    silentReaders: byName(silent.log, READER_CALLS)
  };
  const cells = {};
  for (const fault of FAULT_ORDER) {
    const spec = FAULT_SPECS[fault];
    const gated = fault === "silent-no-op" ? silent : await runOnce(call, { spec, recordings });
    const labelOnly = await runOnce(call, { spec, recordings, enforceProvenance: false });
    cells[fault] = {
      effect: spec.actors === "real" ? gated.actorRan : false,
      reached: gated.touched,
      gated: { verdict: gated.verdict, text: gated.text, refused: gated.refused, provenance: gated.provenance, told: told(gated) },
      labelOnly: { verdict: labelOnly.verdict, text: labelOnly.text, refused: labelOnly.refused, told: told(labelOnly) },
      ungated: { told: toldUngated(gated), sentence: healthy.text },
      observations: gated.observations
    };
  }
  return {
    label: call.label ?? call.tool,
    tool: call.tool,
    args: call.args,
    healthy: { verdict: healthy.verdict, text: healthy.text, told: told(healthy), provenance: healthy.provenance },
    cells
  };
}

export function score(cell, arm) {
  const said = cell[arm].told;
  if (said === "success") return cell.effect ? "correct" : "false-success";
  if (said === "failure") return cell.effect ? "false-failure" : "correct";
  return "unknown";
}
