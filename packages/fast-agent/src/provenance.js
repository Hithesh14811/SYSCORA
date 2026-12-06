// A LABEL IS NOT A CALL.
//
// evidence() refuses a receipt whose `method` equals its `actedVia`, and that
// comparison is between two STRINGS a tool chose to write. It cannot see where
// the reading came from. Measured on 6 Dec 2026 by logging every call each tool
// made against the mock machine, three tools passed that check with a reading
// that was never a second call at all:
//
//   volume       actedVia "audio.endpoint:set",  method "audio.endpoint:get+meter"
//                — the percent it confirmed was the setter's own return value;
//                  the only inspect call ran BEFORE the set.
//   play_music   actedVia "spotify.track.play",  method "spotify.playback:windowTitle"
//                — one call in total; the "window title" was that call's payload.
//                  This is the Table I incident ("the call's own payload
//                  disagreed with the request"), still representable.
//   web_scroll   actedVia "browser.scroll",      method "dom.scrollPosition"
//                — the positions came back inside the scroll call itself.
//
// Different labels, same call. Two reviewers of the paper asked exactly this,
// and the honest answer was that nothing checked it.
//
// So every capability and adapter call a tool makes is now recorded, per tool
// execution, with the order it started and finished in. A CONFIRMED receipt that
// names an actor must be backed by:
//
//   1. a recorded call of the actor it names, which returned;
//   2. a recorded call of the reader it names, which STARTED AFTER that actor
//      call FINISHED — so the reading is neither the act's own payload nor a
//      look taken before the act;
//   3. reader and actor calls that are different calls under different names.
//
// A receipt that fails is DOWNGRADED to UNCONFIRMED, never thrown: the renders
// are already proven to say something honest for an UNCONFIRMED copy of a real
// result (tool-evidence.test.js builds exactly that copy), so a downgrade costs a
// weaker sentence rather than a failed step. It never upgrades anything, and
// REFUTED and UNCONFIRMED receipts pass through untouched — a capability saying
// it failed has nothing to gain by lying (see evidence.js).
//
// WHAT THIS STILL CANNOT SEE. It proves a second, later call was made. It does
// not prove the second call consults different state: `undo` sets the endpoint
// volume and reads it back through a separate, later call, and both go through
// IAudioEndpointVolume. That is recorded per call as `component` — a declared
// trust assumption, kept here as data so it can be read and argued with — and
// reported on the receipt, but it is not enforced, because no check at this
// layer can observe what a COM object does inside itself.

import { AsyncLocalStorage } from "node:async_hooks";
import { performance } from "node:perf_hooks";
import { CONFIRMED, UNCONFIRMED, evidence } from "./evidence.js";

const ledgers = new AsyncLocalStorage();

// One clock for the whole process. A per-ledger counter would be enough for the
// ordering check, but a single sequence makes two ledgers' entries comparable
// in a trace, which is what a person debugging a downgrade wants.
let clock = 0;

/**
 * Run `fn` with a fresh call ledger. Calls made anywhere beneath it — including
 * across awaits — are recorded in that ledger and in no other, so two tools
 * running concurrently (the loop prefetches) never see each other's calls.
 */
export async function withLedger(fn) {
  const ledger = [];
  const value = await ledgers.run(ledger, fn);
  return { value, ledger };
}

/** Record one call in the current ledger, if there is one, and return its result. */
export function traced(name, fn) {
  const ledger = ledgers.getStore();
  if (!ledger) return fn();
  const entry = { name, start: ++clock, end: null, threw: false, startedMs: performance.now(), ms: null };
  ledger.push(entry);
  const finish = (threw) => { entry.end = ++clock; entry.threw = threw; entry.ms = performance.now() - entry.startedMs; };
  let result;
  try {
    result = fn();
  } catch (error) {
    finish(true);
    throw error;
  }
  if (result && typeof result.then === "function") {
    return result.then(
      (value) => { finish(false); return value; },
      (error) => { finish(true); throw error; }
    );
  }
  finish(false);
  return result;
}

/**
 * The adapter, with every method call recorded as `adapter.<method>`. Values
 * that are not functions pass through, and a missing adapter stays missing —
 * several probes build a toolset with no machine behind it at all.
 */
export function tracedAdapter(adapter) {
  if (!adapter || typeof adapter !== "object") return adapter;
  return new Proxy(adapter, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== "function" || typeof property !== "string") return value;
      return (...args) => traced(`adapter.${property}`, () => value.apply(target, args));
    }
  });
}

// ---------------------------------------------------------------------------
// WHICH CALLS CAN STAND BEHIND WHICH LABEL.
//
// Receipts name capabilities in the vocabulary of the tool that wrote them, and
// several labels are satisfied by more than one call (UIA is reached both
// through the adapter and through the `screen.read` capability). Each entry is
// the set of recorded call names that count as that label having happened.
//
// `component` is the declared trust assumption: the piece of the machine whose
// state the call reads or writes. Two calls on the same component are separate
// calls but not separate witnesses.

const capability = (name) => `capability:${name}`;

export const ACTORS = {
  "pointer.clickAt": { calls: [capability("pointer.clickAt"), "adapter.pointerAction", "adapter.invokeControl"], component: "input queue (SendInput)" },
  "uia.invokeControl": { calls: ["adapter.invokeControl"], component: "UI Automation" },
  "pointer.drag": { calls: ["adapter.pointerAction"], component: "input queue (SendInput)" },
  "pointer.stroke": { calls: ["adapter.pointerStroke"], component: "input queue (SendInput)" },
  "pointer.move": { calls: ["adapter.pointerAction"], component: "input queue (SendInput)" },
  "pointer.wheel": { calls: [capability("pointer.wheel"), "adapter.pointerAction"], component: "input queue (SendInput)" },
  "keyboard.type": { calls: [capability("keyboard.type"), "adapter.keyboardAction"], component: "input queue (SendInput)" },
  "keyboard.press": { calls: [capability("keyboard.press"), "adapter.keyboardAction"], component: "input queue (SendInput)" },
  "window.activate": { calls: [capability("window.activate")], component: "window manager" },
  "window.maximize": { calls: [capability("window.maximize")], component: "window manager" },
  "window.minimize": { calls: [capability("window.minimize")], component: "window manager" },
  "window.restore": { calls: [capability("window.restore")], component: "window manager" },
  "application.launch": { calls: [capability("application.launch")], component: "process launcher" },
  "application.close": { calls: [capability("application.close")], component: "window manager" },
  "application.openUrl": { calls: ["adapter.openUrlInApplication"], component: "process launcher" },
  "command.run:Start-Process": { calls: ["adapter.executeCommand", capability("command.run")], component: "process launcher" },
  "filesystem.write": { calls: [capability("filesystem.write")], component: "file system" },
  "clipboard.write": { calls: [capability("clipboard.write")], component: "clipboard" },
  "audio.endpoint:set": { calls: [capability("system.volume.set")], component: "IAudioEndpointVolume" },
  "system.volume.set": { calls: [capability("system.volume.set")], component: "IAudioEndpointVolume" },
  "spotify.track.play": { calls: [capability("spotify.track.play")], component: "Spotify desktop client" },
  "browser.click": { calls: [capability("browser.click")], component: "controlled browser (CDP)" },
  "browser.type": { calls: [capability("browser.type")], component: "controlled browser (CDP)" },
  "browser.scroll": { calls: [capability("browser.scroll")], component: "controlled browser (CDP)" },
  "browser.launch": { calls: [capability("browser.launch")], component: "controlled browser (CDP)" },
  "notes.write": { calls: ["notes.write"], component: "file system" },
  "create_document": { calls: ["document.write"], component: "file system" },
  "capability": { calls: ["capabilities.save"], component: "file system" },
  // undo-files.js, putting a file back from its backup.
  "fs.rm": { calls: ["fs.rm"], component: "file system" },
  "fs.writeFile": { calls: ["fs.writeFile"], component: "file system" }
};

export const READERS = {
  "uia.focusedElement": { calls: ["adapter.focusedElement"], component: "UI Automation" },
  "uia.undoState": { calls: ["adapter.inspectUi", capability("screen.read")], component: "UI Automation" },
  "uia.workspace": { calls: ["adapter.inspectUi", capability("screen.read")], component: "UI Automation" },
  "window.enumerate": { calls: ["adapter.listWindows", capability("window.enumerate")], component: "window manager" },
  "window.foreground": { calls: ["adapter.getForegroundWindow", "adapter.waitForForegroundChange"], component: "window manager" },
  "filesystem.read": { calls: [capability("filesystem.read")], component: "file system" },
  "clipboard.read": { calls: [capability("clipboard.read")], component: "clipboard" },
  "audio.endpoint:get+meter": { calls: [capability("system.volume.inspect")], component: "IAudioEndpointVolume" },
  "audio.endpoint:get": { calls: [capability("system.volume.inspect")], component: "IAudioEndpointVolume" },
  "system.volume.inspect": { calls: [capability("system.volume.inspect")], component: "IAudioEndpointVolume" },
  "spotify.playback:windowTitle": { calls: ["adapter.listWindows", capability("window.enumerate")], component: "window manager" },
  "browser.currentState": { calls: [capability("browser.currentState")], component: "controlled browser (CDP)" },
  "browser.read": { calls: [capability("browser.read")], component: "controlled browser (CDP)" },
  "browser.currentState+read": { calls: [capability("browser.currentState"), capability("browser.read")], component: "controlled browser (CDP)" },
  "dom.scrollPosition": { calls: [capability("browser.currentState")], component: "controlled browser (CDP)" },
  "window.capture:signature": { calls: ["adapter.captureScreen"], component: "screen capture" },
  "screen.read": { calls: [capability("screen.read"), "adapter.inspectUi"], component: "UI Automation" },
  "process.list": { calls: ["adapter.listProcesses"], component: "process table" },
  "notes.read": { calls: ["notes.read"], component: "file system" },
  "document.extract": { calls: ["document.extract"], component: "document parser over the file system" },
  "capabilities.readBack": { calls: ["capabilities.read"], component: "file system" }
};

// Actors whose receipts are outside this rule, and why. Each one "acts" only in
// the sense the repeat guard means — a request was made — and nothing on this
// machine holds a state for a second call to read.
export const OUTSIDE_THE_RULE = {
  github: "a read of api.github.com, declared acting so that a retry counts as an attempt",
  web_scroll: "moves the agent's own reading window over a page it already fetched; nothing on the machine changes",
  "http.get": "a page fetched over HTTP; the fetch is the reading, and nothing on the machine changes",
  "command.run:process-exit": "a command's outcome IS its exit status; there is no second witness to it"
};

/**
 * Check a receipt against the calls that were actually made. Returns
 * `{ status, why?, acted?, read? }` where status is one of:
 *   "not-applicable"  not CONFIRMED, or nothing acted
 *   "outside"         an actor listed in OUTSIDE_THE_RULE
 *   "independent"     backed by a separate, later reading call
 *   "violation"       CONFIRMED without one — `why` says what was missing
 */
export function checkProvenance(receipt, ledger) {
  if (!receipt || receipt.verdict !== CONFIRMED || !receipt.actedVia) return { status: "not-applicable" };
  if (OUTSIDE_THE_RULE[receipt.actedVia]) return { status: "outside", why: OUTSIDE_THE_RULE[receipt.actedVia] };
  const actor = ACTORS[receipt.actedVia];
  if (!actor) {
    return { status: "violation", why: `no recorded call is declared for the actor "${receipt.actedVia}"` };
  }
  const reader = READERS[receipt.method];
  if (!reader) {
    return { status: "violation", why: `no recorded call is declared for the reader "${receipt.method}"` };
  }
  const acts = ledger.filter((entry) => actor.calls.includes(entry.name) && !entry.threw && entry.end != null);
  if (acts.length === 0) {
    return { status: "violation", why: `${receipt.actedVia} was never called and returned` };
  }
  // The LAST act, because a tool that retries (type re-clicks the field and
  // types again) must read after the attempt it is reporting on.
  const acted = acts[acts.length - 1];
  // A read that ANSWERED WITH AN ERROR still counts as a read. Removing a file
  // is confirmed by reading it back and being told it does not exist — undo
  // does exactly that — so the rule is that a separate, later look was taken,
  // not that it returned a value. What the tool made of the answer is the
  // tool's verdict, and the fault matrix is what tests that.
  const read = ledger.find((entry) =>
    reader.calls.includes(entry.name) && !actor.calls.includes(entry.name) && entry.start > acted.end
  );
  if (!read) {
    return {
      status: "violation",
      why: `no ${receipt.method} call was made after ${receipt.actedVia} returned, so the reading came from the ` +
        "act itself or from before it"
    };
  }
  return {
    status: "independent",
    acted: { call: acted.name, at: acted.start, component: actor.component },
    read: { call: read.name, at: read.start, component: reader.component, answered: read.threw ? "an error" : "a value" },
    sharedComponent: actor.component === reader.component
  };
}

/**
 * The result with its receipt checked: unchanged when the receipt is backed,
 * downgraded to UNCONFIRMED when it is not. The receipt carries what was found
 * either way, under `provenance`, so a person reading a trace can see which call
 * acted and which call looked.
 */
export function withProvenance(result, ledger) {
  const receipt = result?.evidence;
  if (!receipt) return result;
  const found = checkProvenance(receipt, ledger);
  if (found.status === "not-applicable") return result;
  if (found.status !== "violation") {
    return { ...result, evidence: Object.freeze({ ...receipt, provenance: found }) };
  }
  const weaker = evidence({
    observed: `${receipt.observed} (not independent: ${found.why})`,
    method: receipt.method,
    actedVia: receipt.actedVia,
    verdict: UNCONFIRMED,
    at: receipt.at
  });
  return { ...result, evidence: Object.freeze({ ...weaker, provenance: found }) };
}

/**
 * Where a tool execution's time went: in calls that act, in calls that read the
 * machine back, and in everything else (the tool's own logic, waits). The
 * read-back is what verification costs, and this is how the paper measures it
 * rather than estimating it.
 */
export function timingOf(ledger, totalMs = null) {
  const acting = new Set(Object.values(ACTORS).flatMap((entry) => entry.calls));
  const reading = new Set(Object.values(READERS).flatMap((entry) => entry.calls).filter((name) => !acting.has(name)));
  const sum = (filter) => ledger.filter(filter).reduce((total, entry) => total + (entry.ms ?? 0), 0);
  return {
    actMs: sum((entry) => acting.has(entry.name)),
    readMs: sum((entry) => reading.has(entry.name)),
    reads: ledger.filter((entry) => reading.has(entry.name)).length,
    ...(totalMs == null ? {} : { totalMs })
  };
}
