// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { SnapFile, FILES } from "../../src/snapfile.ts";
import { Codec, FRAME_HEAD, PAGE } from "../../src/codec.ts";
import { codecWasm, MemDir } from "../util.ts";

async function trial(closeAgain, damage) {
  const dir = new MemDir();
  const open = () => SnapFile.open(dir, new Codec(codecWasm()));
  let snap = await open();
  const ram = new Uint8Array(128 * PAGE).fill(1);
  const a = await snap.save(ram, undefined, "A");
  await snap.prove(snap.current);
  ram[PAGE] = 2;
  await snap.save(ram, undefined, "B");
  await snap.prove(snap.current);
  if (damage) dir.bytes(FILES[0])[a.size + FRAME_HEAD] ^= 1;
  if (closeAgain) {
    ram[2 * PAGE] = 3;
    await snap.save(ram, undefined, "C", {quick:true});
    try { await snap.prove(snap.current); } catch (e) { console.log("close:", e.message); }
  }
  snap.close();
  snap = await open();
  while (snap.present) {
    let bytes = new Uint8Array(ram.length);
    try { await snap.load(bytes, 0); }
    catch { await snap.reject(snap.current); continue; }
    const name = snap.meta();
    const want = new Uint8Array(ram.length).fill(1);
    if (name !== "A") want[PAGE] = 2;
    if (name === "C") want[2 * PAGE] = 3;
    assert.deepEqual(bytes,want);
    snap.close();
    return name;
  }
  snap.close();
  return null;
}
for (const [c,d,want] of [[false,true,"A"],[true,false,"C"],[true,true,"C"]]) {
  const got = await trial(c,d);
  console.log("close =",c,"damage =",d,"restored =",got);
  assert.equal(got,want);
}
