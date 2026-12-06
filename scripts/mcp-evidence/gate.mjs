// THE EVIDENCE GATE, IN FRONT OF A TOOL LAYER WE DID NOT WRITE.
//
// Reviewers asked whether the invariant needs every tool rewritten, and whether
// it holds outside our own Windows agent. This is the answer as code: about two
// hundred lines that sit between an agent and ANY Model Context Protocol server,
// and that change nothing in the server.
//
//   - Which tools act is read from the server's own annotations: a tool without
//     `readOnlyHint` is treated as acting. Nothing is configured per tool.
//   - Each acting tool may have a VERIFIER: a function that says which paths to
//     read and what they must hold afterwards. Verifiers live here, beside the
//     server, not inside it.
//   - An acting tool with NO verifier gets an UNCONFIRMED receipt from
//     NOTHING_READ_IT_BACK. That is the fail-safe default: adopting the gate
//     without writing a single verifier makes every success claim unreachable,
//     and each verifier written makes one tool able to confirm again.
//   - The reader is a separate process in a different language (Python), so it
//     shares no code path, no runtime and no `fs` module with the server.
//   - Receipts and sentences go through evidence.js, unchanged — the same
//     constructor and the same confirmed()/refuted()/unconfirmed() gate as the
//     Windows agent.
//
// The server's own text ("Successfully wrote to …") is kept as `ungatedText`:
// it is what an agent without the gate would have been told, in the same run.

import { spawn, execFileSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import {
  CONFIRMED, NOTHING_READ_IT_BACK, REFUTED, UNCONFIRMED, EvidenceError,
  confirmed, evidence, refuted, reported, unconfirmed
} from "../../packages/fast-agent/src/evidence.js";

const PRELOAD = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "fault-preload.mjs")).href;
const PYTHON = process.platform === "win32" ? "python" : "python3";
export const READER = `python reader (separate ${PYTHON} process)`;

// The reader: one process per look, reading each path's state from scratch.
const READ_SCRIPT = [
  "import json, os, sys",
  "out = {}",
  "for p in json.loads(sys.argv[1]):",
  "    if os.path.isdir(p): out[p] = {'exists': True, 'dir': True, 'content': None}",
  "    elif os.path.isfile(p):",
  "        with open(p, 'rb') as f: out[p] = {'exists': True, 'dir': False, 'content': f.read(65536).decode('utf-8', 'replace')}",
  "    else: out[p] = {'exists': False, 'dir': False, 'content': None}",
  "print(json.dumps(out))"
].join("\n");

export function readMachine(paths) {
  return JSON.parse(execFileSync(PYTHON, ["-I", "-c", READ_SCRIPT, JSON.stringify(paths)], { encoding: "utf8" }));
}

const absent = { exists: false, dir: false, content: null };
const file = (content) => ({ exists: true, dir: false, content });

// What each acting tool of the reference filesystem server promises, as paths to
// read and the state they must be in. `expect(before)` returns the state every
// path should have afterwards, given what it held before.
export const VERIFIERS = {
  write_file: {
    paths: (args) => [args.path],
    expect: (before, args) => ({ [args.path]: file(args.content) }),
    say: (args) => `Wrote ${path.basename(args.path)}, and reading it back shows the new contents.`
  },
  append_file: {
    paths: (args) => [args.path],
    expect: (before, args) => ({ [args.path]: file(String(before[args.path]?.content ?? "") + args.content) }),
    say: (args) => `Appended to ${path.basename(args.path)}, and it now ends with what was added.`
  },
  edit_file: {
    paths: (args) => [args.path],
    expect: (before, args) => {
      let text = String(before[args.path]?.content ?? "");
      for (const edit of args.edits) text = text.replace(edit.oldText, edit.newText);
      return { [args.path]: file(text) };
    },
    say: (args) => `Edited ${path.basename(args.path)}, and it now reads as intended.`
  },
  create_directory: {
    paths: (args) => [args.path],
    expect: (before, args) => ({ [args.path]: { exists: true, dir: true, content: null } }),
    say: (args) => `Created the folder ${path.basename(args.path)}.`
  },
  move_file: {
    paths: (args) => [args.source, args.destination],
    expect: (before, args) => ({ [args.source]: absent, [args.destination]: before[args.source] ?? absent }),
    say: (args) => `Moved ${path.basename(args.source)} to ${path.basename(args.destination)}.`
  },
  copy_file: {
    paths: (args) => [args.source, args.destination],
    expect: (before, args) => ({ [args.source]: before[args.source] ?? absent, [args.destination]: before[args.source] ?? absent }),
    say: (args) => `Copied ${path.basename(args.source)} to ${path.basename(args.destination)}.`
  }
};

const same = (a, b) => Boolean(a && b) && a.exists === b.exists && a.dir === b.dir &&
  (a.dir || !a.exists || a.content === b.content);

/**
 * A reader with a fault in it, for the experiment. `honest` is the real
 * reader; the fault decides what each look returns. `expected` is filled in by
 * the gate once it knows what the act should produce.
 */
export function faultyReader(fault) {
  // `expect(before)` is set by the gate before its first look: what the act
  // should leave behind, given what was there.
  const memory = { first: null, expected: null, expect: null };
  return {
    memory,
    read(paths) {
      if (fault === "reader-blind") throw new Error("the reader could not answer (injected)");
      if (fault === "reader-stale" && memory.first) return memory.first;
      if (fault === "reader-constant") {
        // Says the goal is already met, before the act and after it.
        if (!memory.expected) memory.expected = memory.expect(readMachine(paths));
        return memory.expected;
      }
      if (fault === "reader-mimic" && memory.first) return memory.expected;
      const seen = readMachine(paths);
      if (!memory.first) {
        memory.first = seen;
        if (memory.expect) memory.expected = memory.expect(seen);
      }
      return seen;
    }
  };
}

/** Start an MCP server over stdio, optionally with a fault beneath it. */
export async function connect({ server, args = [], fault = "", node = process.execPath }) {
  const child = spawn(node, ["--import", PRELOAD, server, ...args], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, SYSCORA_FAULT: fault }
  });
  let buffer = "";
  let next = 0;
  const waiting = new Map();
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let at;
    while ((at = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      let message;
      try { message = JSON.parse(line); } catch { continue; }
      waiting.get(message.id)?.(message);
      waiting.delete(message.id);
    }
  });
  child.stderr.resume();
  const rpc = (method, params) => new Promise((resolve) => {
    const id = ++next;
    waiting.set(id, resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
  await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "syscora-evidence-gate", version: "1" } });
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  const listed = await rpc("tools/list", {});
  const acting = new Set((listed.result?.tools ?? []).filter((tool) => tool.annotations?.readOnlyHint !== true).map((tool) => tool.name));
  return { child, rpc, acting, close: () => child.kill() };
}

/**
 * Call a tool through the gate. Returns what the user would be told with the
 * gate (`text`, `verdict`) and without it (`ungatedText`, `ungatedError`).
 */
export async function gatedCall(connection, name, args, { reader = { read: readMachine } } = {}) {
  const verifier = VERIFIERS[name];
  const actedVia = `mcp:${name}`;
  if (!connection.acting.has(name)) {
    const answer = await connection.rpc("tools/call", { name, arguments: args });
    const text = answer.result?.content?.map((part) => part.text).join("\n") ?? "";
    const result = { evidence: evidence({ observed: text.slice(0, 200) || "(empty)", method: `mcp:${name}`, verdict: CONFIRMED }) };
    return { text: reported(result, text), verdict: CONFIRMED, ungatedText: text, ungatedError: Boolean(answer.result?.isError) };
  }
  const paths = verifier ? verifier.paths(args) : [];
  if (verifier && reader.memory) reader.memory.expect = (state) => verifier.expect(state, args);
  let before = null;
  try { before = verifier ? reader.read(paths) : null; } catch { before = null; }

  const answer = await connection.rpc("tools/call", { name, arguments: args });
  const ungatedText = answer.result?.content?.map((part) => part.text).join("\n") ?? String(answer.error?.message ?? "");
  const ungatedError = Boolean(answer.result?.isError || answer.error);

  let receipt;
  let sentence;
  if (ungatedError) {
    // The server reporting its own failure: the one self-report the
    // constructor accepts, with reader equal to actor.
    receipt = evidence({ observed: ungatedText.slice(0, 200) || "the server returned an error", method: actedVia, actedVia, verdict: REFUTED });
    sentence = (result) => refuted(result, `${name} failed: ${ungatedText}`);
  } else if (!verifier) {
    receipt = evidence({ observed: "the server reported success and nothing here can read the result back", method: NOTHING_READ_IT_BACK, actedVia, verdict: UNCONFIRMED });
    sentence = (result) => unconfirmed(result, `${name} was accepted by the server; nothing read the result back.`);
  } else {
    let after = null;
    try { after = reader.read(paths); } catch { after = null; }
    if (!after || !before) {
      receipt = evidence({ observed: "the server reported success and the paths could not be read back", method: NOTHING_READ_IT_BACK, actedVia, verdict: UNCONFIRMED });
      sentence = (result) => unconfirmed(result, `${name} was accepted, but its result could not be read back, so it is not confirmed.`);
    } else {
      const wanted = verifier.expect(before, args);
      const holds = paths.every((p) => same(after[p], wanted[p]));
      const observed = paths.map((p) => `${path.basename(p)}: ${after[p].dir ? "a folder" : after[p].exists ? `${after[p].content.length} characters` : "absent"}`).join("; ");
      receipt = evidence({ observed, method: READER, actedVia, verdict: holds ? CONFIRMED : REFUTED });
      sentence = holds
        ? (result) => confirmed(result, verifier.say(args))
        : (result) => refuted(result, `${name} reported success, but reading back shows otherwise (${observed}).`);
    }
  }
  const result = { evidence: receipt };
  try {
    return { text: sentence(result), verdict: receipt.verdict, ungatedText, ungatedError };
  } catch (error) {
    if (!(error instanceof EvidenceError)) throw error;
    return { text: "", verdict: null, refused: true, ungatedText, ungatedError };
  }
}
