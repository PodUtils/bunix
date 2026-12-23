// SPDX-License-Identifier: 0BSD
// Run a static aarch64 ELF in the kwemu test harness, with or without packs.
// UNKERNEL: directory of the unkernel sources.
// usage: node run.mjs [--jit|--interp|--eager] [--mem64] [--pack DIR]... [--ref] [--scatter] [--chaos] [--go-on]
//        [--lockstep SEED] [--require-pack] [--profile OUT] HARNESS ELF [ARG...]
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { prepare } from "./harness.mjs";
const { PackHost } = await import(`${process.env.UNKERNEL ?? "./unkernel"}/js/core/pack.ts`);
const { createJitHost } = await import(`${process.env.UNKERNEL ?? "./unkernel"}/test/kwemu-jit-host.mjs`);
const argv = process.argv.slice(2);
const opt = { mode: "jit", mem32: true, packs: [], ref: false, scatter: false, chaos: false, goOn: false, lockstep: null, profile: null };
while (argv[0]?.startsWith("--")) {
  const a = argv.shift();
  if (a === "--jit" || a === "--interp" || a === "--eager") opt.mode = a.slice(2);
  else if (a === "--mem64") opt.mem32 = false;
  else if (a === "--pack") opt.packs.push(argv.shift());
  else if (a === "--profile") opt.profile = argv.shift();
  else if (a === "--require-pack") opt.requirePack = true;
  else if (a === "--ref") opt.ref = true;
  else if (a === "--scatter") opt.scatter = true;
  else if (a === "--chaos") opt.chaos = true;
  else if (a === "--go-on") opt.goOn = true;
  else if (a === "--lockstep") opt.lockstep = Number(argv.shift());
  else throw new Error(`unknown option ${a}`);
}
const [harness, elf, ...args] = argv;
const { run, jit, pack } = prepare({
  createJitHost,
  PackHost,
  harness: new WebAssembly.Module(readFileSync(harness)),
  elf: readFileSync(elf),
  name: basename(elf),
  args,
  packs: opt.packs.map((d) => new WebAssembly.Module(readFileSync(`${d}/pack.wasm`))),
  mode: opt.mode,
  mem32: opt.mem32,
  chain: process.env.KWEMU_JIT_CHAIN !== "0",
  flags: 1 | (opt.ref ? 4 : 0) | (opt.scatter ? 8 : 0) | (opt.chaos ? 32 : 0) | (opt.goOn ? 64 : 0) | (opt.lockstep === null ? 0 : 16 | opt.lockstep << 8),
  record: !!opt.profile,
  write: (fd, s) => (fd === 2 ? process.stderr : process.stdout).write(s),
  now: () => Number(process.hrtime.bigint()),
});
// The CPU time of this thread: other work on the host changes it less than the clock.
const t0 = process.threadCpuUsage();
const status = run();
const { user, system } = process.threadCpuUsage(t0);
for (const e of jit.stats.errors) console.error(`jit host: ${e}`);
const { profile, ...stats } = pack.snapshot();
if (opt.requirePack && (!opt.packs.length || stats.active !== opt.packs.length || !(stats.insns > 0))) {
  throw new Error("Expected an active pack with retired instructions");
}
// A fixed slice can be too short for one translated block.
if (opt.lockstep !== null && opt.packs.length &&
    (stats.active !== opt.packs.length || ((opt.lockstep >>> 20) === 0 && !stats.insns))) {
  throw new Error("The requested packs did not execute in lockstep");
}
console.error(`[run] status=${status} cpu=${((user + system) / 1e6).toFixed(3)} jit: ${jit.stats.compiles} compiles, ${(jit.stats.bytes / 1024) | 0} KiB; packs: ${JSON.stringify(stats)}`);
if (opt.profile) writeFileSync(opt.profile, JSON.stringify(profile));
process.exitCode = status;
