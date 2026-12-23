// SPDX-License-Identifier: 0BSD
// Faults of the image store and of the page's side that an outside review
// found: orders that come at the same time, answers that never end, and a
// page that ends.
//
//	node --test mem/test/lifecycle.test.mjs
import "./sdk.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { ChunkStore, CHUNK } from "../src/chunkstore.ts";
import { CachedImage } from "../src/image.ts";
const { Machine } = await import("../src/machine.ts");

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const id = (sha256, size = CHUNK) => ({ sha256, size });

function codec() {
  const raw = new Uint8Array(CHUNK);
  function hash(bytes, seed = 0n) {
    return createHash("sha256").update(String(seed)).update(bytes)
      .digest().readBigUInt64LE();
  }
  return { raw, hash, hashRaw: (n, seed) => hash(raw.subarray(0, n), seed) };
}

class Directory {
  files = new Map();
  async open(name, create, shared = false) {
    await this.beforeOpen?.(name, shared);
    let f = this.files.get(name);
    if (!f) {
      assert.ok(create);
      f = { live: Buffer.alloc(0), disk: Buffer.alloc(0), locks: new Set() };
      this.files.set(name, f);
    }
    if ([...f.locks].some(lock => !shared || !lock.shared)) {
      throw Object.assign(new Error(name), { name: "DiskInUseError" });
    }
    const lock = { shared };
    f.locks.add(lock);
    return {
      getSize: () => f.live.length,
      read: (b, { at }) => {
        if (at >= f.live.length) return 0;
        const bytes = f.live.subarray(at, at + b.length);
        b.set(bytes);
        return bytes.length;
      },
      write: (b, { at }) => {
        if (this.failWrite === name) throw new Error("quota");
        if (at + b.length > f.live.length) {
          const next = Buffer.alloc(at + b.length);
          next.set(f.live);
          f.live = next;
        }
        f.live.set(b, at);
        return b.length;
      },
      truncate: n => { f.live = f.live.subarray(0, n); },
      flush: () => {
        if (this.failFlush === name) throw new Error("flush");
        f.disk = Buffer.from(f.live);
      },
      close: () => f.locks.delete(lock),
    };
  }
  cut() {
    for (const f of this.files.values()) f.live = Buffer.from(f.disk);
  }
}

const store = (dir, identity) =>
  ChunkStore.open(dir, codec(), { id: identity, waitMs: -1 });

function body(bytes) {
  return new ReadableStream({
    start(c) { c.enqueue(bytes); c.close(); },
  });
}

function image(dir, identity, source, options = {}) {
  return CachedImage.open({
    dir, id: identity, source, codec: codec(), waitMs: 30, ...options,
  });
}

async function machine() {
  let worker;
  const m = await Machine.open({
    module: {}, codec: new ArrayBuffer(0), boot: {}, dir: "test",
    kernelId: "test", abi: "test", agent: { file: "agent", args: [] },
    policy: false,
    makeWorker() {
      worker = {
        frozen: false, saves: 0,
        terminate() {},
        emit(data) { this.onmessage({ data }); },
        postMessage(msg) {
          if (msg.t === "boot") {
            queueMicrotask(() => this.emit({
              t: "boot", ok: true, report: { how: "booted" },
            }));
          } else if (msg.t === "save-now") {
            this.frozen = true;
            this.saves++;
            Atomics.store(msg.done, 0, 1);
          } else if (msg.t === "call" && msg.op !== "pending") {
            if (msg.op === "freeze") this.frozen = true;
            if (msg.op === "thaw") this.frozen = false;
            queueMicrotask(() => this.emit({ t: "reply", id: msg.id }));
          }
        },
      };
      return worker;
    },
  });
  return { m, current: () => worker };
}

test("A: a successful end hold survives ordinary resume", async t => {
  const old = Object.getOwnPropertyDescriptor(globalThis, "crossOriginIsolated");
  Object.defineProperty(globalThis, "crossOriginIsolated", {
    configurable: true, value: true,
  });
  t.after(() => {
    if (old) Object.defineProperty(globalThis, "crossOriginIsolated", old);
    else delete globalThis.crossOriginIsolated;
  });
  const { m, current } = await machine();
  t.after(() => m.close());
  await m.freeze();
  assert.equal(m.saveNow(10), true);
  void m.resume().catch(() => {});
  await delay(0);
  const remainedHeld = current().frozen;
  const success = m.saveNow(10);
  assert.ok(!success || current().frozen, "acknowledged a running guest");
  assert.ok(remainedHeld, "ordinary resume broke the end hold");
  m.goOn();
});

test("a save that is written but not proven is never called saved", async t => {
  const old = Object.getOwnPropertyDescriptor(globalThis, "crossOriginIsolated");
  Object.defineProperty(globalThis, "crossOriginIsolated", { configurable: true, value: true });
  t.after(() => {
    if (old) Object.defineProperty(globalThis, "crossOriginIsolated", old);
    else delete globalThis.crossOriginIsolated;
  });
  const { m, current } = await machine();
  t.after(() => m.close());
  const worker = current(), post = worker.postMessage.bind(worker);
  let done;
  worker.postMessage = msg => (msg.t === "save-now" ? void Atomics.store(done = msg.done, 0, 3) : post(msg));
  assert.deepEqual([m.written, m.saveNow(5), m.written], [false, false, true]);
  Atomics.store(done, 0, 1);
  assert.deepEqual([m.saveNow(5), m.written], [true, true]);
  Atomics.store(done, 0, 2);
  assert.equal(m.written, false);
  m.goOn();
  assert.equal(m.written, false);
});

test("B: an incoming reader cannot use a slot from before reset", async t => {
  const d = new Directory();
  const a = id("A", 2 * CHUNK), b = id("B", 2 * CHUNK);
  const first = await store(d, a);
  first.codec.raw.fill(17);
  first.store(0);
  first.flush();

  const entered = Promise.withResolvers(), proceed = Promise.withResolvers();
  let intercept = true;
  d.beforeOpen = async (name, shared) => {
    if (intercept && name === "readers" && shared) {
      intercept = false;
      entered.resolve();
      await proceed.promise;
    }
  };
  const opening = store(d, a);
  await entered.promise;
  first.close();
  const writer = await store(d, b);
  t.after(() => writer.close());
  proceed.resolve();
  const reader = await opening;
  t.after(() => reader.close());

  writer.codec.raw.fill(17);
  d.failWrite = "index";
  writer.store(0);
  delete d.failWrite;
  if (!reader.load(0)) return; // A safe reader can discard the stale entry.
  const now = performance.now();
  t.mock.method(performance, "now", () => now + 61_000);
  writer.codec.raw.fill(29);
  writer.store(1);
  const dst = new Uint8Array(1);
  reader.read(0, 0, dst);
  assert.equal(dst[0], 17);
});

test("C: adding publisher hashes rechecks an existing disk hit", async t => {
  const d = new Directory(), identity = id("release", 1);
  const stale = await store(d, identity);
  stale.codec.raw[0] = 5;
  stale.store(0);
  stale.close();
  const good = Uint8Array.of(9);
  const hashes = createHash("sha256").update(good).digest().subarray(0, 16);
  const im = await image(d, identity, { read: async () => body(good) }, { hashes });
  t.after(() => im.close());
  const out = new Uint8Array(1);
  await im.read(0, [out]);
  assert.deepEqual(out, good);
});

test("D: promotion after reopening flushes inherited data", async () => {
  const d = new Directory(), identity = id("release", 1);
  const first = await store(d, identity);
  first.codec.raw[0] = 7;
  d.failFlush = "chunks";
  assert.equal(first.store(0), true);
  assert.equal(first.complete, false);
  first.close();
  delete d.failFlush;
  const second = await store(d, identity);
  assert.ok(second.load(0));
  second.flush();
  assert.ok(second.complete);
  second.close();
  d.cut();
  const third = await store(d, identity);
  try {
    if (third.complete) assert.ok(third.load(0), "offline chunk disappeared");
  } finally { third.close(); }
});

test("E: a request that never answers is ended and asked again, and the guest gets its bytes", async () => {
  let asked = 0;
  const im = await image(new Directory(), id("release", 1), {
    read: async () => ++asked < 3 ? new ReadableStream({}) : body(Uint8Array.of(5)),
  }, { waitMs: 20 }), out = new Uint8Array(1);
  const result = Promise.resolve(im.read(0, [out])).then(() => "read", () => "error");
  try {
    assert.equal(await Promise.race([result, delay(3000).then(() => "hung")]), "read");
    assert.equal(asked, 3);
  } finally { im.close(); }
});

test("F: close cancels a delivered but not yet registered body", async () => {
  const entered = Promise.withResolvers(), reply = Promise.withResolvers();
  let cancelled = false;
  const im = await image(new Directory(), id("release", 1), {
    read() { entered.resolve(); return reply.promise; },
  });
  const result = Promise.resolve(im.read(0, [new Uint8Array(1)]))
    .then(() => "read", () => "closed");
  await entered.promise;
  reply.resolve(new ReadableStream({ cancel() { cancelled = true; } }));
  im.close();
  assert.equal(await Promise.race([result, delay(200).then(() => "hung")]), "closed");
  assert.ok(cancelled);
});

test("G: background filling can persist a RAM hit after quota recovers", async t => {
  const d = new Directory();
  const im = await image(d, id("release", 1), {
    read: async () => body(Uint8Array.of(8)),
  });
  t.after(() => im.close());
  d.failWrite = "chunks";
  await im.fetchRange(0, 1, "low");
  assert.equal(im.store.count, 0);
  delete d.failWrite;
  const now = performance.now();
  t.mock.method(performance, "now", () => now + 61_000);
  await im.fetchRange(0, 1, "low");
  assert.ok(im.store.has(0));
});

test("H: a read-only follower can read across two chunks with one RAM slot", async t => {
  const d = new Directory(), identity = id("release", 2 * CHUNK);
  const owner = await store(d, identity);
  t.after(() => owner.close());
  let requests = 0;
  const im = await image(d, identity, {
    async read(from, to) {
      if (++requests > 8) throw new Error("repeated transfers");
      return body(new Uint8Array(to - from).fill(from === 0 ? 1 : 2));
    },
  }, { ramBytes: CHUNK });
  t.after(() => im.close());
  assert.equal(im.store.writes, false);
  const out = new Uint8Array(2);
  await im.read(CHUNK - 1, [out]);
  assert.deepEqual([...out], [1, 2]);
});

test("offline readiness waits for the names of the image files to survive a power cut", async t => {
	const d = new Directory(), identity = id("release", 1);
	let attempts = 0, allowed = false, durableNames = false;
	d.syncNames = async () => {
		attempts++;
		if (!allowed) throw new Error("the drive is full");
		durableNames = true;
	};
	const bytes = Uint8Array.of(37);
	let requests = 0;
	const im = await image(d, identity, { async read() { requests++; return body(bytes); } });
	t.after(() => im.close());
	const { fetchRest } = await import("../src/prefetch.ts");
	const rest = fetchRest(im, () => true, new AbortController().signal, () => false, 0);
	for (let n = 0; n < 100 && !attempts && !im.store.complete; n++) await delay(10);
	assert.equal(im.store.count, 1);
	assert.equal(im.store.complete, false);
	assert.ok(attempts > 0);
	allowed = true;
	im.retry();
	assert.equal(await Promise.race([rest, delay(3000)]), true);
	assert.equal(durableNames, true);
	assert.equal(requests, 1);
	im.close();
	d.cut();
	if (!durableNames) d.files.clear();
	const next = await store(d, identity);
	try {
		assert.equal(next.complete, true);
		assert.equal(next.load(0), true);
		assert.equal(next.codec.raw[0], 37);
	} finally { next.close(); }
});

test("I: close rejects calls and unexpected exit rejects readiness", async () => {
  const first = await machine();
  const call = first.m.ask("pending").then(() => "reply", () => "error");
  first.m.close();

  const second = await machine();
  try {
    const ready = second.m.ready.then(() => "ready", () => "error");
    second.current().emit({
      t: "exit", saved: false, reason: "guest exited", code: 1, kind: "exit",
    });
    const bounded = p => Promise.race([p, delay(100).then(() => "hung")]);
    assert.deepEqual(await Promise.all([bounded(call), bounded(ready)]), ["error", "error"]);
  } finally { second.m.close(); }
});
