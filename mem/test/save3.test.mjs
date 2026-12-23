// SPDX-License-Identifier: 0BSD
// Faults of the save file and of the image store that the third outside review found.
import "./sdk.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { SnapFile } from "../src/snapfile.ts";
import { DATA } from "../src/snaphead.ts";
import { FRAME_HEAD, PAGE } from "../src/codec.ts";
import { CHUNK } from "../src/chunkstore.ts";
import { CachedImage } from "../src/image.ts";

function codec() {
  const raw = new Uint8Array(CHUNK);
  const frame = new Uint8Array(FRAME_HEAD + CHUNK);
  function hash(bytes, seed = 0n) {
    const digest = createHash("sha256").update(String(seed)).update(bytes).digest();
    return digest.readBigUInt64LE();
  }
  return {
    raw, frame, hash,
    hashRaw: (n, seed) => hash(raw.subarray(0, n), seed),
    hashFrame: (at, n, seed) => hash(frame.subarray(at, at + n), seed),
    hashPage: p => hash(raw.subarray(p * PAGE, (p + 1) * PAGE)),
    zeroPage: p => !raw.subarray(p * PAGE, (p + 1) * PAGE).some(Boolean),
    compress: n => n
  };
}

function directory() {
  const files = new Map();
  return {
    files, failHeads: false, async syncNames() {},
    async open(name) {
      if (!files.has(name)) files.set(name, { bytes: new Uint8Array() });
      const f = files.get(name);
      const resize = n => {
        const b = new Uint8Array(n);
        b.set(f.bytes.subarray(0, n));
        f.bytes = b;
      };
      return {
        getSize: () => f.bytes.length,
        read(b, { at }) {
          const part = f.bytes.subarray(at, at + b.length);
          b.set(part);
          return part.length;
        },
        write: (b, { at }) => {
          if (this.failHeads && at < DATA) throw Error("head write interrupted");
          if (f.bytes.length < at + b.length) resize(at + b.length);
          f.bytes.set(b, at);
          return b.length;
        },
        truncate: resize, flush() {}, close() {}
      };
    }
  };
}

test("names that cannot be made safe are tried again, and the save says so", async () => {
  const dir = directory();
  let tries = 0;
  dir.syncNames = async () => { if (++tries < 3) throw Error("name sync failed"); };
  const snap = await SnapFile.open(dir, codec());
  try {
    // It survives the end of the tab and of the browser, so it is a save.
    assert.equal((await snap.save(new Uint8Array(PAGE), undefined, {})).named, false);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(tries, 2);
    await snap.save(new Uint8Array(PAGE), undefined, {});
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(tries, 3);
    assert.equal((await snap.save(new Uint8Array(PAGE), undefined, {})).named, true);
  } finally {
    snap.close();
  }
});

test("failed rollover preserves a replayable save", async () => {
  const dir = directory();
  for (const value of [1, 2]) {
    const snap = await SnapFile.open(dir, codec());
    await snap.save(new Uint8Array(PAGE).fill(value), undefined, { value });
    snap.close();
  }
  dir.files.get("snapshot-2").bytes[DATA + FRAME_HEAD] ^= 1;
  const writer = await SnapFile.open(dir, codec());
  dir.failHeads = true;
  await assert.rejects(writer.save(new Uint8Array(PAGE).fill(3), undefined, {}));
  writer.close();
  dir.failHeads = false;
  const reader = await SnapFile.open(dir, codec());
  try {
    while (reader.present) {
      try {
        await reader.verify();
        return;
      } catch {
        await reader.reject();
      }
    }
    assert.fail("both snapshots became unreadable");
  } finally {
    reader.close();
  }
});

function body(bytes) {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    }
  });
}

const digest16 = bytes => createHash("sha256").update(bytes).digest().subarray(0, 16);

test("an unchecked intervening writer cannot inherit a list", async () => {
  const dir = directory();
  const good = new Uint8Array(CHUNK + 1).fill(7);
  const hashes = Buffer.concat([digest16(good.subarray(0, CHUNK)), digest16(good.subarray(CHUNK))]);
  const open = (list, value) => CachedImage.open({
    dir, codec: codec(), id: { sha256: "same-image", size: good.length },
    hashes: list,
    source: { async read(a, b) { return body(new Uint8Array(b - a).fill(value)); } }
  });
  (await open(hashes, 7)).close();
  const unchecked = await open(null, 9);
  await unchecked.fetchRange(0, 1);
  unchecked.close();
  const checked = await open(hashes, 7);
  try {
    const out = new Uint8Array(1);
    await checked.read(0, [out]);
    assert.equal(out[0], 7);
  } finally {
    checked.close();
  }
});

test("without safe names no save goes over an older one", async () => {
  const dir = directory();
  let good = false;
  dir.syncNames = async () => { if (!good) throw Error("name sync failed"); };
  // Each session starts without the hashes of the pages, so it saves all of them, in the other file.
  const save = async (value) => {
    const snap = await SnapFile.open(dir, codec());
    try {
      return await snap.save(new Uint8Array(PAGE).fill(value), undefined, { value });
    } finally {
      snap.close();
    }
  };
  assert.equal((await save(1)).named, false);
  assert.equal((await save(2)).named, false);
  const files = () => ["snapshot", "snapshot-2"].map((n) => dir.files.get(n).bytes.slice()), was = files();
  await assert.rejects(save(3), /not safe/);
  assert.deepEqual(files(), was);
  good = true;
  assert.equal((await save(3)).named, true);
});
