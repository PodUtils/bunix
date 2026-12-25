// SPDX-License-Identifier: 0BSD
// Image storage, pending guest reads and the lifetime of a machine.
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
    return createHash("sha256").update(String(seed)).update(bytes).digest().readBigUInt64LE();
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

const store = (dir, identity) => ChunkStore.open(dir, codec(), { id: identity, waitMs: -1 });

function body(bytes) {
  return new ReadableStream({ start(c) { c.enqueue(bytes); c.close(); } });
}

function image(dir, identity, source, options = {}) {
  return CachedImage.open({ dir, id: identity, source, codec: codec(), waitMs: 30, ...options });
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

for (const claim of [false, true]) test(`a guest read verifies the replacement chunk across writer exit, claim=${claim}`, async t => {
	const d = new Directory(), identity = id("release", 2 * CHUNK);
	const bytes = new Uint8Array(identity.size).fill(17, 0, CHUNK).fill(29, CHUNK);
	const hashes = Buffer.concat([0, 1].map(c => createHash("sha256")
		.update(bytes.subarray(c * CHUNK, (c + 1) * CHUNK)).digest().subarray(0, 16)));
	const writer = await store(d, identity);
	t.after(() => writer.close());
	for (const c of [0, 1]) {
		writer.codec.raw.set(bytes.subarray(c * CHUNK, (c + 1) * CHUNK));
		assert.ok(writer.store(c));
	}
	const reader = await image(d, identity, { read: async (from, to) => body(bytes.slice(from, to)) }, { hashes });
	t.after(() => reader.close());
	assert.equal(reader.store.writes, false);
	const entered = Promise.withResolvers(), resume = Promise.withResolvers();
	const digest = crypto.subtle.digest.bind(crypto.subtle);
	t.mock.method(crypto.subtle, "digest", async (...args) => {
		entered.resolve();
		await resume.promise;
		return digest(...args);
	});
	const out = new Uint8Array(2), read = Promise.resolve(reader.read(CHUNK - 1, [out]));
	try {
		await entered.promise;
		// The writer finds damage. Its source sends the second chunk in place of the first.
		d.files.get("chunks").live[0] ^= 1;
		assert.equal(writer.load(0), false);
		writer.codec.raw.set(bytes.subarray(CHUNK));
		assert.ok(writer.store(0));
		writer.close();
		if (claim) assert.ok(await reader.store.claim());
	} finally {
		resume.resolve();
	}
	await read;
	assert.deepEqual([...out], [17, 29]);
});

test("a follower checks new entries after a writer stops using the published hashes", async t => {
	const d = new Directory(), identity = id("release", CHUNK + 1);
	const bytes = new Uint8Array(identity.size).fill(17);
	bytes[CHUNK] = 29;
	const hashes = Buffer.concat([bytes.subarray(0, CHUNK), bytes.subarray(CHUNK)]
		.map(b => createHash("sha256").update(b).digest().subarray(0, 16)));
	const source = { read: async (from, to) => body(bytes.slice(from, to)) };
	const seed = await image(d, identity, source, { hashes });
	await seed.fetchRange(0, 1);
	seed.close();
	const writer = await store(d, identity);
	t.after(() => writer.close());
	const reader = await image(d, identity, source, { hashes });
	t.after(() => reader.close());
	assert.equal(reader.store.writes, false);
	writer.codec.raw[0] = 61;
	assert.ok(writer.store(1));
	const out = new Uint8Array(1);
	await reader.read(CHUNK, [out]);
	assert.equal(out[0], 29);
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

for (const name of ["index", "chunks"]) test(`repair of a cut ${name} must reach disk before either machine reports ready`, async t => {
	const d = new Directory(), identity = id("release", CHUNK + 1);
	const first = await store(d, identity);
	first.codec.raw.fill(17);
	assert.ok(first.store(0));
	first.codec.raw[0] = 29;
	assert.ok(first.store(1));
	assert.ok(first.complete);
	first.close();
	const file = d.files.get(name);
	file.disk = file.disk.subarray(0, -1);
	d.cut();
	const writer = await store(d, identity), reader = await store(d, identity);
	t.after(() => { reader.close(); writer.close(); });
	assert.equal(reader.writes, false);
	assert.equal(writer.complete, false);
	assert.equal(reader.complete, false);
	assert.ok(writer.load(0));
	assert.equal(writer.load(1), false);
	d.failFlush = "chunks";
	writer.codec.raw[0] = 29;
	assert.ok(writer.store(1));
	assert.equal(writer.complete, false, "the repair is still in the drive cache");
	for (const c of [0, 1]) {
		if (!reader.has(c)) reader.refresh(c);
		assert.ok(reader.load(c));
	}
	assert.equal(await reader.finish(), false, "the old head cannot certify the repair");
	const visitor = await store(d, identity);
	try {
		assert.equal(visitor.complete, false, "a new tab sees the repair in progress");
	} finally { visitor.close(); }
	delete d.failFlush;
	assert.equal(await writer.finish(), true);
	assert.equal(await reader.finish(), true);
	reader.close();
	writer.close();
	d.cut();
	const next = await store(d, identity);
	try {
		assert.ok(next.complete);
		assert.ok(next.load(0));
		assert.ok(next.codec.raw.every(b => b === 17));
		assert.ok(next.load(1));
		assert.equal(next.codec.raw[0], 29);
	} finally { next.close(); }
});

for (const op of ["open", "reset"]) test(`an invalid image length preserves the only stored copy during ${op}`, async t => {
	const d = new Directory(), original = id("original", 1), first = await store(d, original);
	t.after(() => first.close());
	first.codec.raw[0] = 53;
	assert.ok(first.store(0));
	if (op === "open") first.close();
	for (const size of [0, 0.5, -1, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
		const other = id("replacement", size);
		await assert.rejects(op === "reset" ? first.reset(other) : store(d, other).then(s => s.close()), { code: "content-damaged" });
	}
	first.close();
	const kept = await store(d, original);
	t.after(() => kept.close());
	assert.equal(kept.complete, true);
	assert.ok(kept.load(0));
	assert.equal(kept.codec.raw[0], 53);
});

test("rejecting an invalid piece size preserves the image on disk", async () => {
	const d = new Directory(), identity = id("original", 1), first = await store(d, identity);
	first.codec.raw[0] = 53;
	assert.ok(first.store(0));
	assert.ok(first.complete);
	first.close();
	const source = { piece: CHUNK + 1, read: async () => { throw new Error("offline"); } };
	await assert.rejects(image(d, id("replacement", 1), source), { code: "content-damaged" });
	const next = await store(d, identity);
	try {
		assert.ok(next.complete);
		assert.ok(next.load(0));
		assert.equal(next.codec.raw[0], 53);
	} finally { next.close(); }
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

test("background loading repairs a chunk lost during the final directory sync", async t => {
	const d = new Directory(), entered = Promise.withResolvers(), resume = Promise.withResolvers();
	d.syncNames = async () => { entered.resolve(); await resume.promise; };
	let requests = 0;
	const im = await image(d, id("release", 1), {
		read: async () => { requests++; return body(Uint8Array.of(37)); },
	});
	const stop = new AbortController();
	const { fetchRest } = await import("../src/prefetch.ts");
	const rest = fetchRest(im, () => true, stop.signal, () => false, 0);
	t.after(async () => { resume.resolve(); stop.abort(); im.close(); await rest; });
	await entered.promise;
	im.ram.shrink();
	d.files.get("chunks").live[0] ^= 1;
	assert.equal(im.store.load(0), false);
	resume.resolve();
	assert.equal(await Promise.race([rest, delay(4000).then(() => "still incomplete")]), true);
	assert.equal(requests, 2);
	assert.ok(im.store.load(0));
	assert.equal(im.codec.raw[0], 37);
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
