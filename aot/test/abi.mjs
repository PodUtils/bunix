// SPDX-License-Identifier: 0BSD
// Which packs a kernel takes. Each pack that does not fit must be left out
// with the right code, and the guest must run right without it.
//
//   UNKERNEL=DIR node abi.mjs HARNESS32 HARNESS64 ELF DIR/pack.wasm OTHER/pack.wasm [ARG...]
//
// The first pack must be one for ELF, the other one for another program. For another layout the test changes the ABI
// text of the pack, or the text in the kernel's file.
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { prepare } from "../harness.mjs";
const src = process.env.UNKERNEL ?? "./unkernel";
const { PackHost, kernelPackAbi, packAbiId, packAbout } = await import(`${src}/js/core/pack.ts`);
const { createJitHost } = await import(`${src}/test/kwemu-jit-host.mjs`);
const [k32, k64, elf, file, file2, ...args] = process.argv.slice(2);
const kernel = readFileSync(k32), wide = k64 === "-" ? null : readFileSync(k64), bytes = readFileSync(file);

/** A copy of a file with a text changed for one of the same length. */
function change(from, a, b) {
  const out = Uint8Array.from(from), at = Buffer.from(out.buffer).indexOf(a);
  if (at < 0 || a === b || a.length !== b.length) throw new Error(`no text ${a}`);
  out.set(Buffer.from(b), at);
  return out;
}

function start(harness, packs, { late, mem32 = true, mode = "jit" } = {}) {
  let out = "", n = 0;
  const m = prepare({
    createJitHost, PackHost, harness: new WebAssembly.Module(harness), elf: readFileSync(elf), name: basename(elf), args,
    packs: late ? [] : packs, mode, mem32, flags: 0,
    write: (_, s) => { out += s; if (late && ++n === 1) m.pack.add(packs); },
    now: () => 1e9,
  });
  const status = m.run();
  return { out, status, stats: m.pack.snapshot() };
}

const pack = new WebAssembly.Module(bytes), other = (a, b) => new WebAssembly.Module(change(bytes, a, b));
const foreign = new WebAssembly.Module(readFileSync(file2));
const noPack = new WebAssembly.Module(Uint8Array.of(0, 0x61, 0x73, 0x6d, 1, 0, 0, 0));
const want = start(kernel, [], { mode: "interp" });
if (want.status !== 0) throw Error(`reference guest exited ${want.status}`);
let bad = 0;
/** Packs in use, and the codes of the refusals. */
function check(name, got, active, ...codes) {
  const ran = active > 0 && name !== "only a pack of another program";
  const s = got.stats, e = s.errors.map((x) => x.code);
  const ok = got.out === want.out && got.status === want.status && s.active === active && (s.insns > 0) === ran && `${e}` === `${codes}`;
  if (!ok) bad++;
  console.log(`${ok ? "ok  " : "BAD "} ${name}: ${s.active} in use, ${s.insns} instructions in packs${s.errors.map((x) => `; ${x.code}: ${x.detail}`).join("")}`);
}

const about = packAbout(pack), text = kernelPackAbi(kernel);
if (text !== about.abi || packAbiId(text) !== about.id) { bad++; console.log(`BAD  the text in the file of the kernel: ${text}`); }
const field = (key) => new RegExp(`\\b${key}=\\d+`).exec(about.abi)[0];
const helpers = field("helpers"), calls = field("calls"), dtlb = field("dtlb");
check("no pack", start(kernel, []), 0);
check("a pack that fits", start(kernel, [pack]), 1);
check("a pack that comes late", start(kernel, [pack], { late: true }), 1);
check("a pack with other helpers", start(kernel, [other(helpers, "helpers=9")]), 0, "abi");
check("a pack with another TLB", start(kernel, [other(dtlb, dtlb.slice(0, -1) + "1")]), 0, "abi");
check("a kernel with other helpers", start(change(kernel, helpers, "helpers=9"), [pack]), 0, "abi");
check("a pack for more CPUs", start(kernel, [other("smp=0", "smp=1")]), 0, "abi");
check("a pack for 64-bit memory", start(kernel, [other("mem=32", "mem=64")]), 0, "abi");
if (wide) check("a kernel with 64-bit memory", start(wide, [pack], { mem32: false }), 0, "abi");
check("one that fits after one that does not", start(kernel, [other(calls, "calls=9"), pack]), 1, "abi");
check("the same pack two times", start(kernel, [pack, pack]), 2);
check("after a pack of another program", start(kernel, [foreign, pack]), 2);
check("only a pack of another program", start(kernel, [foreign]), 1);
const slots = /"slots": \d+, /.exec(new TextDecoder("latin1").decode(bytes))[0];
check("one that needs too many slots", start(kernel, [other(slots, '"slots":9e9,'.padEnd(slots.length)), pack]), 1, "full");
check("another index version", start(kernel, [other("KWPK\x02", "KWPK\x03")]), 0, "index");
check("a module that is not a pack", start(kernel, [noPack]), 0, "index");
console.log(bad ? `${bad} bad` : "all right");
process.exit(bad ? 1 : 0);
