// SPDX-License-Identifier: 0BSD
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const subject = pathToFileURL(resolve("disk/src/folder-copy.ts")).href;
const stubs = `
  export class CorruptDiskError extends Error { name = "CorruptDiskError"; }
  export const errorName = e => e.name;
  export function readFully(file, out, at) {
    const bytes = file.subarray(at, at + out.length);
    out.set(bytes);
    return bytes.length;
  }
  export async function fix(d, capture) {
    capture();
    return { point: { id: d.super.id, gen: 1 }, end() {} };
  }
  export const VERSION = 1, mustKnow = () => {};
  export const readCkptHead = null, Codec = null, SegDisk = null;
  export const CKPT = [], CURRENT = "", SUPER = "", segName = String;
  export const newId = null, writeSuper = null, writeFully = null;
`;
const stubURL = "data:text/javascript," + encodeURIComponent(stubs);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === subject && specifier.startsWith("./")) {
      return { url: stubURL, shortCircuit: true };
    }
    return next(specifier, context);
  }
});
const { updateCopy, copiesIn, OtherCopyError } = await import(subject);
hooks.deregister();

class Directory {
  files = new Map();
  beforePut = async () => {};
  async list() { return [...this.files.keys()]; }
  async size(name) { return this.files.get(name)?.length ?? null; }
  async time(name) { return this.files.has(name) ? 1000 : null; }
  async read(name, at, n) { return this.files.get(name).slice(at, at + n); }
  async remove(name) { this.files.delete(name); }
  async write(name, pieces) {
    const all = [];
    for await (const piece of pieces) all.push(Buffer.from(piece));
    await this.beforePut(name);
    this.files.set(name, Buffer.concat(all));
  }
}

function disk(id, born, byte) {
  const payload = Uint8Array.of(byte);
  const sup = { id, uid: "0123456789abcdef", identity: "image",
    line: 1, size: 4096, segment: 4096, refuse: 0 };
  const segs = { count: 1, live: [1], born: [born], used: [1],
    hold: () => payload, release() {} };
  const store = { super: sup, line: 1, segs, log: { seg: 0 }, cold: { seg: 0 } };
  return { super: sup, store, keeper: { store, secure() {},
    ckpt: { size: 1, slot: 0 }, files: { ckpts: [Uint8Array.of(born)] } } };
}

const options = () => ({ about: {}, known: new Map() });
const piece = index => index.segments[0].pieces[0].file;
const isIndexName = name => /^index-[ab]\.json$/.test(name);

test("cached damage cannot cost the last recoverable state", async () => {
  const dir = new Directory(), opts = options();
  await updateCopy(dir, disk("A", 1, 11), opts);
  await updateCopy(dir, disk("A", 2, 22), opts);
  const [latest] = await copiesIn(dir);
  dir.files.set(piece(latest), Buffer.from([99]));
  let reported = false;
  try {
    await updateCopy(dir, disk("A", 2, 22), opts);
    reported = true;
  } catch {}
  const states = await copiesIn(dir);
  const values = states.map(s => dir.files.get(piece(s))?.[0]);
  assert.ok(values.includes(11) || values.includes(22), "no intact state remains");
  if (reported) assert.equal(values[0], 22, "reported saved with damaged data");
});

test("pre-existing slot survives first publication", async () => {
  const dir = new Directory(), original = Buffer.alloc(17);
  dir.files.set("index-a.json", original);
  try { await updateCopy(dir, disk("A", 1, 11), options()); } catch {}
  assert.deepEqual(dir.files.get("index-a.json"), original);
});

test("returned backup requires fresh approval", async () => {
  const dir = new Directory();
  await updateCopy(dir, disk("B", 1, 11), options());
  const backup = new Map(dir.files);
  await updateCopy(dir, disk("A", 2, 22), { ...options(), replace: "B" });
  for (const [name, bytes] of backup) dir.files.set(name, bytes);
  await assert.rejects(updateCopy(dir, disk("A", 2, 22), options()), OtherCopyError);
});

test("cancelled writer cannot roll back a newer publication", async () => {
  const dir = new Directory(), controller = new AbortController();
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  dir.beforePut = async name => {
    if (!isIndexName(name)) return;
    dir.beforePut = async () => {};
    entered.resolve();
    await resume.promise;
  };
  const old = updateCopy(dir, disk("A", 1, 11),
    { ...options(), signal: controller.signal }).catch(() => {});
  await entered.promise;
  controller.abort();
  try {
    await updateCopy(dir, disk("A", 2, 22), options());
  } finally {
    resume.resolve();
    await old;
  }
  const [latest] = await copiesIn(dir);
  assert.equal(dir.files.get(piece(latest))?.[0], 22);
});

test("bounded discovery never requests an enormous single allocation", async () => {
  const dir = new Directory(), reads = [];
  dir.size = async name => name === "index-a.json" ? 2 ** 40 : null;
  dir.read = async (_name, _at, n) => {
    reads.push(n);
    throw new Error("fake ends the read without allocating");
  };
  try { await copiesIn(dir); } catch {}
  assert.ok(reads.every(n => n < 2 ** 40));
});
