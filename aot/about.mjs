#!/usr/bin/env node
// SPDX-License-Identifier: 0BSD
// What packs say of themselves, as JSON for a release manifest, and whether a
// kernel takes them. Exit code 1: one does not fit.
//
//   UNKERNEL=DIR node about.mjs [--kernel unkernel.wasm] [--memory64] PACK.wasm... [--offer PACK.wasm]...
//
// `load` says when the page gets a pack: "start", or for --offer "use": when
// the guest runs a page of `marks` (PackOffer in kwemu's pack.ts).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { parseArgs } from "node:util";

const { kernelPackAbi, packAbiId, packAbout } = await import(`${process.env.UNKERNEL ?? "./unkernel"}/js/core/pack.ts`);
const { values: opt, positionals } = parseArgs({ allowPositionals: true, options: { interface: { type: "boolean" }, kernel: { type: "string" }, memory64: { type: "boolean" }, offer: { type: "string", multiple: true, default: [] } } });
const abi = opt.kernel && kernelPackAbi(readFileSync(opt.kernel), opt.memory64);
if (opt.interface) {
  const version = /^kwpack=(\d+)\b/.exec(abi ?? "");
  if (!version || !abi.includes(" smp=0 ") || !abi.endsWith(" mem=32")) {
    throw new Error("expected a 32-bit single-CPU pack interface in --kernel");
  }
  console.log(version[1]);
  process.exit(0);
}
const packs = [...positionals.map((f) => [f, "start"]), ...opt.offer.map((f) => [f, "use"])].map(([f, load]) => {
  const bytes = readFileSync(f), about = packAbout(new WebAssembly.Module(bytes));
  return { file: basename(f), load, sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.length, ...about, ...(opt.kernel ? { fits: about.abi === abi } : {}) };
});
console.log(JSON.stringify({ ...(opt.kernel ? { kernel: basename(opt.kernel), kernelPackId: abi ? packAbiId(abi) : null } : {}), packs }, null, 1));
if (opt.kernel && !packs.every((p) => p.fits)) process.exitCode = 1;
