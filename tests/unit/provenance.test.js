// A LABEL IS NOT A CALL — the tests that hold provenance.js to that.
//
// evidence() compares two strings. These tests prove the call ledger compares
// what actually ran: that a reading taken before the act, a reading that was the
// act's own payload, and a reader nobody declared are each caught — and that
// every acting tool in the product, run for real against the mock machine, is
// backed by a separate, later reading or is listed as outside the rule with a
// reason. Every assertion here was watched failing with the check neutered
// (checkProvenance returning "independent" unconditionally) before it was kept.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CONFIRMED, REFUTED, UNCONFIRMED, evidence } from "../../packages/fast-agent/src/evidence.js";
import {
  ACTORS, OUTSIDE_THE_RULE, READERS, checkProvenance, traced, withLedger, withProvenance
} from "../../packages/fast-agent/src/provenance.js";
import { harness } from "./fixtures/mock-machine.js";
import { ACTING_CALLS } from "./fixtures/faults.js";

const confirmedReceipt = (method = "uia.focusedElement", actedVia = "pointer.clickAt") =>
  evidence({ observed: "the focused control is Send", method, actedVia, verdict: CONFIRMED });

async function ledgerOf(steps) {
  const { ledger } = await withLedger(async () => {
    for (const step of steps) await traced(step, async () => step);
  });
  return ledger;
}

test("a reading taken after the act backs a CONFIRMED receipt", async () => {
  const ledger = await ledgerOf(["capability:pointer.clickAt", "adapter.focusedElement"]);
  const found = checkProvenance(confirmedReceipt(), ledger);
  assert.equal(found.status, "independent");
  assert.equal(found.acted.call, "capability:pointer.clickAt");
  assert.equal(found.read.call, "adapter.focusedElement");
});

test("a reading taken BEFORE the act does not", async () => {
  const ledger = await ledgerOf(["adapter.focusedElement", "capability:pointer.clickAt"]);
  const found = checkProvenance(confirmedReceipt(), ledger);
  assert.equal(found.status, "violation");
  assert.match(found.why, /after pointer\.clickAt returned/);
});

test("a reading that was the act's own payload does not — the label differs, the call does not", async () => {
  // The volume, play_music and web_scroll shape before 6 Dec 2026: one call,
  // and a receipt naming a reader that never ran.
  const ledger = await ledgerOf(["capability:system.volume.set"]);
  const found = checkProvenance(confirmedReceipt("audio.endpoint:get+meter", "audio.endpoint:set"), ledger);
  assert.equal(found.status, "violation");
});

test("a reader or actor that is not declared is not trusted", async () => {
  const ledger = await ledgerOf(["capability:pointer.clickAt", "adapter.focusedElement"]);
  assert.equal(checkProvenance(confirmedReceipt("my.own.check"), ledger).status, "violation");
  assert.equal(checkProvenance(confirmedReceipt("uia.focusedElement", "pointer.teleport"), ledger).status, "violation");
});

test("an actor that threw cannot be the act a reading confirms", async () => {
  const { ledger } = await withLedger(async () => {
    await traced("capability:pointer.clickAt", async () => { throw new Error("SendInput returned 0"); }).catch(() => {});
    await traced("adapter.focusedElement", async () => ({}));
  });
  assert.equal(checkProvenance(confirmedReceipt(), ledger).status, "violation");
});

test("REFUTED and UNCONFIRMED pass untouched, and nothing is ever upgraded", async () => {
  const ledger = await ledgerOf([]);
  for (const verdict of [REFUTED, UNCONFIRMED]) {
    const receipt = evidence({ observed: "x", method: "uia.focusedElement", actedVia: "pointer.clickAt", verdict });
    const result = { evidence: receipt };
    assert.equal(withProvenance(result, ledger), result);
  }
  const downgraded = withProvenance({ evidence: confirmedReceipt() }, ledger);
  assert.equal(downgraded.evidence.verdict, UNCONFIRMED);
  assert.match(downgraded.evidence.observed, /not independent/);
  assert.equal(downgraded.evidence.provenance.status, "violation");
});

test("two tools running at once never see each other's calls", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const first = withLedger(async () => {
    await traced("capability:pointer.clickAt", async () => gate);
    await traced("adapter.focusedElement", async () => ({}));
  });
  const second = withLedger(async () => {
    await traced("capability:clipboard.write", async () => ({}));
    release();
    await traced("capability:clipboard.read", async () => ({}));
  });
  const [a, b] = await Promise.all([first, second]);
  assert.deepEqual(a.ledger.map((entry) => entry.name), ["capability:pointer.clickAt", "adapter.focusedElement"]);
  assert.deepEqual(b.ledger.map((entry) => entry.name), ["capability:clipboard.write", "capability:clipboard.read"]);
});

test("every declared actor and reader names at least one call", () => {
  for (const [label, entry] of [...Object.entries(ACTORS), ...Object.entries(READERS)]) {
    assert.ok(Array.isArray(entry.calls) && entry.calls.length > 0, `${label} names no call`);
    assert.ok(String(entry.component ?? "").trim(), `${label} declares no component`);
  }
  for (const [label, why] of Object.entries(OUTSIDE_THE_RULE)) {
    assert.ok(String(why).trim().length > 20, `${label} is outside the rule without a reason`);
  }
});

// Every acting tool the fault experiment drives, plus the ones it cannot reach,
// run once on a healthy machine. None may reach a user as CONFIRMED on the
// strength of a reading that was not a separate, later call.
test("no acting tool confirms anything without a separate reading after it acted", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "syscora-provenance-"));
  try {
    const extra = [
      { tool: "move_mouse", args: { x: 400, y: 300 }, needsReading: true },
      { tool: "new_document", args: { application: "app" }, needsReading: true },
      { tool: "open_url", args: { url: "https://example.com/" } },
      { tool: "remember", args: { fact: "the project lives in the work folder" }, notes: true },
      { tool: "undo", args: {}, needsUndoable: true },
      {
        tool: "create_document",
        args: { filename: "Provenance check", format: "pdf", title: "Check", content: "## A heading\n\nA paragraph." },
        folder: true
      }
    ];
    const problems = [];
    let independent = 0;
    for (const call of [...ACTING_CALLS, ...extra]) {
      const files = new Map(call.file ? [call.file] : []);
      const { toolset } = harness({ files, basePath: call.notes ? root : undefined });
      if (call.needsReading) await toolset.execute("screen", { application: "app" });
      if (call.needsUndoable) await toolset.execute("volume", { percent: 40 });
      const outcome = await toolset.execute(call.tool, call.folder ? { ...call.args, folder: root } : call.args);
      const receipt = outcome.raw?.evidence;
      const label = call.label ?? call.tool;
      if (receipt?.provenance?.status === "violation") problems.push(`${label}: ${receipt.provenance.why}`);
      if (receipt?.verdict === CONFIRMED) {
        if (!["independent", "outside"].includes(receipt.provenance?.status)) {
          problems.push(`${label}: CONFIRMED with provenance ${JSON.stringify(receipt.provenance ?? null)}`);
        } else {
          independent += 1;
        }
      }
    }
    assert.deepEqual(problems, []);
    // THIS MUST BE ABLE TO FAIL: a run in which nothing confirmed would pass the
    // assertion above vacuously.
    assert.ok(independent >= 15, `only ${independent} tools confirmed anything — the fixture is not exercising the rule`);
  } finally {
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  }
});
