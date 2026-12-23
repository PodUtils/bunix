// SPDX-License-Identifier: 0BSD
// Run a static aarch64 ELF in the kwemu test harness, with or without packs.
// UNKERNEL: directory of the unkernel sources.
// usage: node run.mjs [--jit|--interp|--eager] [--mem64] [--pack DIR] [--ref] [--scatter]
//        [--lockstep SEED] [--profile OUT] HARNESS ELF [ARG...]
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { createPackHost } from "./pack-host.mjs";
const { createJitHost } = await import(`${process.env.UNKERNEL ?? "./unkernel"}/test/kwemu-jit-host.mjs`);
const argv = process.argv.slice(2);
const opt = { mode: "jit", mem32: true, pack: null, ref: false, scatter: false, lockstep: null, profile: null };
while (argv[0]?.startsWith("--")) {
  const a = argv.shift();
  if (a === "--jit" || a === "--interp" || a === "--eager") opt.mode = a.slice(2);
  else if (a === "--mem64") opt.mem32 = false;
  else if (a === "--pack") opt.pack = argv.shift();
  else if (a === "--profile") opt.profile = argv.shift();
  else if (a === "--ref") opt.ref = true;
  else if (a === "--scatter") opt.scatter = true;
  else if (a === "--lockstep") opt.lockstep = Number(argv.shift());
  else throw new Error(`unknown option ${a}`);
}
const [harness, elf, ...args] = argv;
if (opt.profile && !opt.pack) opt.mode = "interp";
const dec = new TextDecoder();
let mem;
process.env.KWEMU_JIT_CHAIN ??= "1";
const jit = createJitHost({ available: opt.mode !== "interp", eager: opt.mode === "eager", mem32: opt.mem32, chain: process.env.KWEMU_JIT_CHAIN === "1" });
const packs = opt.pack ? [{ module: new WebAssembly.Module(readFileSync(`${opt.pack}/pack.wasm`)), index: JSON.parse(readFileSync(`${opt.pack}/pack.json`, "utf8")) }] : [];
const pack = createPackHost(packs, !!opt.profile);
const inst = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(harness)), {
  env: {
    host_write: (fd, p, n) => (fd === 2 ? process.stderr : process.stdout).write(dec.decode(new Uint8Array(mem.buffer, Number(p), Number(n)).slice())),
    host_now_ns: () => Number(process.hrtime.bigint()),
  },
  unkernel: { ...jit.imports, ...pack.imports },
});
const ex = inst.exports;
mem = ex.memory;
jit.attach(ex);
pack.attach(ex);
const big = BigInt;
const image = readFileSync(elf);
const argBytes = new TextEncoder().encode([basename(elf), ...args].join("\0") + "\0");
const ptr = Number(ex.kwh_buf(big(image.length + argBytes.length)));
new Uint8Array(mem.buffer, ptr, image.length).set(image);
new Uint8Array(mem.buffer, ptr + image.length, argBytes.length).set(argBytes);
// The CPU time of this thread: other work on the host changes it less than the clock.
const t0 = process.threadCpuUsage();
const status = ex.kwh_run(big(image.length), big(argBytes.length), 1 | (opt.ref ? 4 : 0) | (opt.scatter ? 8 : 0) | (opt.lockstep === null ? 0 : 16 | opt.lockstep << 8));
const { user, system } = process.threadCpuUsage(t0);
for (const e of jit.stats.errors) console.error(`jit host: ${e}`);
console.error(`[run] status=${status} cpu=${((user + system) / 1e6).toFixed(3)} jit: ${jit.stats.compiles} compiles, ${(jit.stats.bytes / 1024) | 0} KiB; packs: ${JSON.stringify(pack.stats)}`);
if (opt.profile) writeFileSync(opt.profile, JSON.stringify(pack.profile()));
process.exitCode = status;
