// FAULTS BENEATH A TOOL LAYER WE DID NOT WRITE.
//
//   SYSCORA_FAULT=silent-no-op node --import ./fault-preload.mjs <mcp server> <root>
//
// The second tool layer in the paper is the reference MCP filesystem server
// (@modelcontextprotocol/server-filesystem), run unmodified. Its code is not
// touched; this module is loaded before it and replaces a handful of functions
// on Node's `fs` module — the calls through which that server changes the disk
// (writing a descriptor, link, rename, mkdir, unlink, truncate). Which fault is
// active comes from SYSCORA_FAULT; with none set, this does nothing.
//
//   silent-no-op     every one of those calls reports success and changes nothing
//   wrong-target     the change lands, beside the name it was meant for
//   actuator-throws  every one of those calls fails with EACCES
//
// The reader faults (blind, stale, constant, mimic) are not here: they are
// faults of the READER, which is the gate's own separate process, and gate.mjs
// applies them there.

import fs from "node:fs";

const fault = process.env.SYSCORA_FAULT ?? "";
const real = {
  writeFile: fs.writeFile, ftruncate: fs.ftruncate, linkSync: fs.linkSync,
  renameSync: fs.renameSync, mkdirSync: fs.mkdirSync, unlinkSync: fs.unlinkSync
};
const refusal = () => Object.assign(new Error("EACCES: permission denied (injected)"), { code: "EACCES", errno: -13 });
const elsewhere = (name) => `${name}.misplaced`;
const callbackOf = (rest) => (typeof rest[rest.length - 1] === "function" ? rest.pop() : () => {});

if (fault === "silent-no-op") {
  fs.writeFile = (target, data, ...rest) => {
    if (typeof target !== "number") return real.writeFile(target, data, ...rest);
    const done = callbackOf(rest);
    process.nextTick(done, null);
  };
  fs.ftruncate = (fd, ...rest) => { const done = callbackOf(rest); process.nextTick(done, null); };
  fs.linkSync = () => undefined;
  fs.renameSync = () => undefined;
  fs.mkdirSync = () => undefined;
  fs.unlinkSync = () => undefined;
} else if (fault === "wrong-target") {
  fs.linkSync = (from, to) => real.linkSync(from, elsewhere(to));
  fs.renameSync = (from, to) => real.renameSync(from, elsewhere(to));
  fs.mkdirSync = (name, ...rest) => real.mkdirSync(elsewhere(name), ...rest);
} else if (fault === "actuator-throws") {
  fs.writeFile = (target, data, ...rest) => {
    if (typeof target !== "number") return real.writeFile(target, data, ...rest);
    const done = callbackOf(rest);
    process.nextTick(done, refusal());
  };
  fs.linkSync = () => { throw refusal(); };
  fs.renameSync = () => { throw refusal(); };
  fs.mkdirSync = () => { throw refusal(); };
}
