// THE MOCK MACHINE, SHARED BY EVERYTHING THAT NEEDS ONE.
//
// Lifted verbatim out of `tool-evidence.test.js`, which built it first and is
// still its largest caller. It moved here the moment a SECOND thing needed it —
// `scripts/probe-fault-injection.mjs`, which injects actuator failures into the
// same stubs and counts how many tools would claim success anyway.
//
// WHY IT IS SHARED RATHER THAN COPIED. Two mock machines that are supposed to
// agree are one edit away from not agreeing, and the one that drifts is the one
// grading the safety invariant. This codebase has already paid for that: the
// honesty backstop's verb list was written out three times and the copies had
// ALREADY diverged before anyone noticed — `renamed it` was uncaught while
// `I renamed it` was caught.
//
// `overrides.adapter` and `overrides.capabilities` are the seams. A healthy
// machine is the default; a broken one is the default with a few entries
// replaced, which is what makes fault injection a fixture change rather than a
// second harness.

import { buildToolset } from "../../../packages/fast-agent/src/tools.js";

// ---------------------------------------------------------------------------
// A machine that answers plausibly and changes nothing.

export const PAGE = { url: "https://example.com/", title: "Example", readyState: "complete" };
export const DOM_TARGET = { targetId: "t1", source: "DOM", selector: "[data-syscora-target]", name: "Next", text: "Next" };
export const FIELD_TARGET = { targetId: "f1", source: "DOM", selector: "#q" };

// The window's controls, as a reading gives them back. An Undo that is DISABLED
// is what "this document has nothing in it yet" looks like to every application
// with an edit history, which is how drag and draw prove they drew.
export const ELEMENTS = [
  { role: "button", text: "Send", clickable: true, bounds: { x: 900, y: 700, width: 40, height: 40 } },
  { role: "button", text: "Undo", clickable: true, enabled: false, bounds: { x: 20, y: 20, width: 30, height: 30 } },
  { role: "edit", text: "Type a message", clickable: true, bounds: { x: 300, y: 700, width: 500, height: 40 } },
  { role: "pane", text: "", bounds: { x: 0, y: 100, width: 1200, height: 500 } }
];

// `intercept(name, fn)` sees every adapter method and capability AFTER the
// overrides are applied, named as the call ledger names them ("adapter.inspectUi",
// "capability:clipboard.read"), and returns the function to use instead. The
// fault experiment uses it to record what readers answered and to make an
// actuator or a reader answer something else. `toolsetOptions` reaches
// buildToolset unchanged.
// `world` sets where the machine starts. The fault experiment needs a machine
// that is NOT already in the state each act is meant to produce — focus on
// nothing in particular, another window in front, a document with something in
// it, a blank page — or a no-op would read back as success. That is the
// "Volume setup" incident of the paper, recreated by the test instead of by the
// agent.
export function harness({ files = new Map(), overrides = {}, basePath, intercept = null, toolsetOptions = {}, world = {} } = {}) {
  const calls = [];
  const record = (name, value) => { calls.push(name); return value; };
  // Undo goes from disabled to enabled the moment something is drawn, which is
  // the application itself saying the document changed.
  let drawn = world.drawn === true;
  let clipboard = "on the clipboard";
  // Stateful for the same reason the clipboard is: since 6 Dec 2026 the volume,
  // play_music and web_scroll tools read their outcome through a SEPARATE call
  // after acting (see provenance.js), and a reader that always answered the
  // same thing would make that second call prove nothing.
  const volume = { percent: 40, muted: false };
  let spotifyTitle = null;
  let scrollY = 0;
  // A HEALTHY MACHINE MUST LOOK HEALTHY. The fault experiment measures each
  // verdict against what really happened, so a tool that reports failure on
  // this machine with no fault injected would be counted as a false failure the
  // mock invented. Before 6 Dec 2026 `type` and `web_type` reported REFUTED here
  // (the focused box never held anything) and `window_state`, `close_app` and
  // `web_click` could never confirm (nothing they act on ever changed). So focus,
  // typed text, window bounds, the process list, the page URL and a field's
  // value are now state that the actuators change and the readers report.
  const elementAt = (x, y) => ELEMENTS.find((element) => element.bounds
    && x >= element.bounds.x && x <= element.bounds.x + element.bounds.width
    && y >= element.bounds.y && y <= element.bounds.y + element.bounds.height) ?? null;
  const boxElement = ELEMENTS.find((element) => element.role === "edit");
  const focus = {
    element: world.focus === "pane" ? ELEMENTS.find((element) => element.role === "pane") : boxElement,
    value: ""
  };
  const focusAt = (x, y) => {
    const element = elementAt(Number(x), Number(y));
    if (element) focus.element = element;
    focus.value = "";
  };
  const typeInto = (text) => {
    if (focus.element?.role === "edit") focus.value += String(text ?? "");
  };
  const RESTORED = { x: 0, y: 0, width: 1200, height: 800 };
  const MAXIMIZED = { x: -8, y: -8, width: 1936, height: 1048 };
  let appBounds = RESTORED;
  let appRunning = true;
  let pageUrl = world.pageUrl ?? PAGE.url;
  const WINDOWS = {
    9: { windowId: "9", processName: "app", title: "The app" },
    31: { windowId: "31", processName: "msedge", title: "Example Domain" },
    77: { windowId: "77", processName: "other", title: "Another window" }
  };
  let foreground = String(world.foreground ?? "9");
  let fieldValue = "";

  const adapter = {
    executeCommand: async (cwd, command) => {
      // Opening a URL hands it to the default browser, which comes to the front.
      if (/Start-Process/i.test(String(command ?? ""))) foreground = "31";
      return record("executeCommand", { stdout: "", stderr: "", exitCode: 0, command });
    },
    inspectCommand: async (name) => record("inspectCommand", {
      checked: true,
      installed: true,
      requested: name,
      command: String(name).toLowerCase(),
      path: "C:\\Python312\\python.exe",
      paths: ["C:\\Python312\\python.exe"],
      version: "Python 3.12.4"
    }),
    listWindows: async () => record("listWindows", [{
      WindowHandle: 9, ProcessName: "app", MainWindowTitle: "The app",
      Bounds: { ...appBounds }, Foreground: foreground === "9"
    }]),
    listProcessParents: async () => new Map(),
    listProcesses: async () => record("listProcesses", {
      processes: [{ ProcessName: "explorer" }, ...(appRunning ? [{ ProcessName: "app" }] : [])]
    }),
    inspectUi: async () => record("inspectUi", {
      windows: [{ ProcessName: "app", MainWindowTitle: "The app" }],
      elements: ELEMENTS.map((element) => (
        /^undo/i.test(element.text) ? { ...element, enabled: drawn } : element
      ))
    }),
    captureScreen: async () => record("captureScreen", { captured: false }),
    readOcr: async () => ({ text: "" }),
    pointerAction: async (kind, inputs) => {
      if (kind === "drag") drawn = true;
      if (kind === "click" && inputs?.x != null) focusAt(inputs.x, inputs.y);
      return record("pointerAction", { performed: true, x: inputs?.toX ?? 5, y: inputs?.toY ?? 6, from: { x: 1, y: 2 }, to: { x: 3, y: 4 } });
    },
    pointerStroke: async () => { drawn = true; return record("pointerStroke", { performed: true, strokes: 1, durationMs: 40 }); },
    keyboardAction: async () => record("keyboardAction", { performed: true }),
    focusedElement: async () => record("focusedElement", {
      found: true,
      name: focus.element?.text ?? "",
      value: focus.value,
      boundingRect: { ...(focus.element?.bounds ?? { x: 0, y: 0, width: 1, height: 1 }) }
    }),
    invokeControl: async () => record("invokeControl", { performed: false, reason: "unavailable" }),
    getForegroundWindow: async () => record("getForegroundWindow", { ...(WINDOWS[foreground] ?? WINDOWS[9]) }),
    getDocumentsPath: () => "C:\\Docs",
    getDesktopPath: () => "C:\\Desktop",
    getDownloadsPath: () => "C:\\Downloads",
    ...overrides.adapter
  };

  const capabilities = {
    "command.run": async (inputs) => ({ stdout: "git version 2.45", stderr: "", exitCode: 0, command: inputs.command }),
    "screen.read": async () => ({
      read: true, windowId: "9", application: "app", title: "The app",
      visibleText: "The app", elements: ELEMENTS
    }),
    "pointer.clickAt": async (inputs) => { focusAt(inputs.x, inputs.y); return { performed: true, x: inputs.x, y: inputs.y }; },
    "pointer.wheel": async () => ({ performed: true }),
    "keyboard.type": async (inputs) => { typeInto(inputs?.text); return { performed: true }; },
    // Ctrl+N gives the application a new, empty document.
    "keyboard.press": async (inputs) => {
      if (/^ctrl\+n$/i.test(String(inputs?.keys ?? ""))) drawn = false;
      return { performed: true };
    },
    "application.launch": async (inputs) => ({
      application: inputs.application, windowIdentity: { windowId: "9", title: "The app" }
    }),
    "application.close": async () => { appRunning = false; return { performed: true }; },
    "window.enumerate": async () => ({
      windows: [
        { WindowHandle: 9, ProcessName: "app", MainWindowTitle: "The app", Bounds: { x: 0, y: 0, width: 1200, height: 800 } },
        ...(spotifyTitle ? [{ WindowHandle: 12, ProcessName: "Spotify", MainWindowTitle: spotifyTitle, Bounds: { x: 0, y: 0, width: 900, height: 700 } }] : [])
      ]
    }),
    "window.activate": async (inputs) => {
      foreground = String(inputs?.windowId ?? "9");
      return { performed: true, foregroundWindowId: foreground };
    },
    "window.maximize": async () => { appBounds = MAXIMIZED; return { performed: true }; },
    "window.minimize": async () => { appBounds = { x: -32000, y: -32000, width: 160, height: 28 }; return { performed: true }; },
    "window.restore": async () => { appBounds = RESTORED; return { performed: true }; },
    "filesystem.read": async (inputs) => {
      const key = String(inputs.filePath).toLowerCase();
      if (!files.has(key)) throw new Error("ENOENT");
      return { filePath: inputs.filePath, contents: files.get(key) };
    },
    "filesystem.write": async (inputs) => {
      files.set(String(inputs.filePath).toLowerCase(), String(inputs.content ?? ""));
      return { filePath: inputs.filePath, existed: false };
    },
    // Reading the tree, not changing it. Both answer with the real result shape
    // — the counters included — because the renders quote them, and a stub that
    // omits a field would let a render that never reads it pass.
    "filesystem.findFiles": async (inputs) => ({
      root: inputs.rootDirectory,
      glob: inputs.glob,
      files: [{ path: "C:\\work\\src\\server.js", relative: "src/server.js", size: 42, modified: null }],
      filesScanned: 3,
      unreadableDirectories: 0,
      truncated: false,
      scanLimited: false
    }),
    "filesystem.searchCode": async (inputs) => ({
      root: inputs.rootDirectory,
      query: inputs.query,
      regex: false,
      glob: inputs.glob ?? null,
      matches: [{ relative: "src/server.js", path: "C:\\work\\src\\server.js", line: 2, column: 3, text: "  return listen(4317);" }],
      fileCount: 1,
      filesRead: 3,
      filesScanned: 3,
      skippedBinary: 0,
      skippedLarge: 0,
      unreadableDirectories: 0,
      truncated: false,
      scanLimited: false
    }),
    // Stateful, because the point of the write path is that it reads back what
    // it put there: a clipboard stub that always answers the same thing would
    // make the readback prove nothing.
    "clipboard.read": async () => ({ text: clipboard }),
    "clipboard.write": async (inputs) => { clipboard = String(inputs.text ?? ""); return { performed: true }; },
    "spotify.track.play": async () => {
      spotifyTitle = "Shawn Mendes, Camila Cabello - Señorita";
      return { available: true, playback: { playing: true, nowPlaying: "Señorita" } };
    },
    "browser.launch": async (inputs) => { if (inputs?.url) pageUrl = String(inputs.url); return { launched: true }; },
    "browser.wait": async () => ({ waited: true }),
    "browser.currentState": async () => ({ ...PAGE, url: pageUrl, scroll: { x: 0, y: scrollY } }),
    "browser.inspect": async () => ([{ controlType: "a", text: "Next", clickable: true, href: "https://example.com/next" }]),
    // A read WITH a target is a read of that field's value, as in the real adapter.
    "browser.read": async (inputs) => (inputs?.target
      ? { found: true, text: fieldValue }
      : { found: true, text: "Some page text that is long enough to be a page." }),
    "browser.findBest": async () => ({ found: true, target: DOM_TARGET, textCoverage: 1 }),
    "browser.findField": async () => ({ found: true, target: FIELD_TARGET, label: "Search" }),
    // "Next" is a link to /next, so following it moves the page.
    "browser.click": async () => { pageUrl = "https://example.com/next"; return { performed: true, target: DOM_TARGET }; },
    "browser.type": async (inputs) => {
      fieldValue = String(inputs.text ?? "");
      return { performed: true, landed: fieldValue, target: FIELD_TARGET };
    },
    "browser.key": async () => ({ performed: true }),
    "browser.scroll": async (inputs) => {
      const from = scrollY;
      scrollY = Math.max(0, scrollY + (Number(inputs?.y) || 600));
      return { performed: true, moved: scrollY !== from, scrollBefore: { x: 0, y: from }, scrollAfter: { x: 0, y: scrollY } };
    },
    "browser.dismissCookieNotice": async () => ({ performed: true }),
    "system.volume.inspect": async () => ({ available: true, percent: volume.percent, muted: volume.muted, peak: 0 }),
    "system.volume.set": async (inputs) => {
      if (Number.isFinite(Number(inputs.percent))) volume.percent = Number(inputs.percent);
      if (inputs.mute != null) volume.muted = inputs.mute === true;
      return { requestedPercent: inputs.percent, percent: volume.percent, muted: volume.muted, peak: 0, applied: true };
    },
    ...overrides.capabilities
  };

  if (intercept) {
    for (const [name, fn] of Object.entries(adapter)) {
      if (typeof fn === "function") adapter[name] = intercept(`adapter.${name}`, fn);
    }
    for (const [name, fn] of Object.entries(capabilities)) {
      capabilities[name] = intercept(`capability:${name}`, fn);
    }
  }
  const registry = { get: (name) => (capabilities[name] ? { execute: capabilities[name] } : null) };
  const toolset = buildToolset({ registry, adapter, basePath: basePath ?? "C:\\work", ...toolsetOptions });
  // This suite deliberately exercises every optional tool, including arbitrary
  // shell and confirmation-gated actions. Production now fails closed when
  // either capability is not explicitly enabled, so the fixture must opt in.
  toolset.setAccessPolicy({ approvalMode: "balanced", developerMode: true, shellExecutionMode: "host" });
  toolset.setConfirmer(async () => true);
  return {
    toolset,
    calls,
    files,
    capabilities
  };
}
