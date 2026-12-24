// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import type { MachineStats } from "../../../mem/src/machine.ts";
import { CACHE, Content } from "../../src/content.ts";
import { part } from "../../src/release.ts";
import { Offline } from "../../src/offline.ts";
import { proofOf, REST, restOf } from "../../src/proof.ts";
import type { Host } from "../../src/host.ts";
import type { Machine } from "../../../mem/src/machine.ts";
import { asRoot, FakeHost, MemCaches, MemDir, release, settle, site, until } from "./fakes.ts";

const stats = (offline: boolean, chunks: number, total: number, failed = 0) => ({ offline, image: { chunks, total, failed } }) as unknown as MachineStats;

test("background loading retries a failure that arrives after the next timer tick", async () => {
	const host = new FakeHost(), first = Promise.withResolvers<void>(), log: string[] = [];
	let calls = 0;
	const m = { fetchRest: async () => { if (++calls === 1) await first.promise; } } as unknown as Machine;
	const go = restOf(host, m, () => true, (line) => log.push(line));
	const loading = go();
	await host.pass(REST);
	assert.equal(calls, 1);
	first.reject(new Error("worker unavailable"));
	await loading;
	assert.equal(log.length, 1);
	await host.pass(2 * REST);
	assert.equal(calls, 2);
	await host.pass(2 * REST);
	await go();
	assert.equal(calls, 2, "a successful load stays finished");
});

test("a guest gets time to answer after a network wait entirely between proof samples", async () => {
	let tick = () => {}, stopped = 0;
	const host = { every(_ms: number, fn: () => void) { tick = fn; return () => { stopped++; }; } } as unknown as Host;
	const image = { stuckMs: 0, lastMiss: 0 };
	const machine = { stats: { image } } as unknown as Machine;
	const answer = Promise.withResolvers<string>(), proof = proofOf(host, machine, answer.promise);
	for (let i = 0; i < 4; i++) tick();
	// The network stopped and came back during the last minute of the trial.
	image.lastMiss = 250_000;
	tick();
	answer.resolve("ready");
	assert.equal(await proof, "ready");
	assert.equal(stopped, 1);
});

test("the page says that Linux starts without internet only when each part is here, and gets what is missing", async () => {
	const { release: r, files } = await release(), s = r.systems.test!, bad = new Set([`c/${s.runtime}/codec.wasm`, `c/${s.packs[0]}/a.wasm`]), good = site(files), log: string[] = [], pauses: number[] = [];
	const content = new Content({ page: new URL("http://site/"), pauses: [], caches: new MemCaches(), root: asRoot(new MemDir()), fetch: async (u, i) => (bad.has(new URL(String(u)).pathname.slice(1)) ? new Response("", { status: 500 }) : good(u, i)) });
	let shell = false, go: () => void = () => {};
	const o = new Offline({ shell: async () => shell, log: (l) => void log.push(l), pause: (ms) => (pauses.push(ms), new Promise((r) => (go = r))) });
	assert.equal(o.state.ready, false);
	assert.equal(o.state.all, 0, "nothing to say yet");
	const done = o.keep(content, r, s);
	await until(() => pauses.length === 1);
	o.stats(stats(true, 4, 4));
	const image = r.parts[s.image]!.bytes, kernel = r.parts[s.kernel]!.bytes, runtime = r.parts[s.runtime]!.bytes;
	assert.deepEqual(o.state, { ready: false, missing: true, have: image + kernel, all: image + kernel + runtime, waits: true, noRoom: false });
	assert.ok(log.some((l) => l.includes("content-missing")));

	bad.clear();
	go();
	await until(() => pauses.length === 2);
	assert.equal(o.state.ready, false, "the page itself is not kept yet");
	shell = true;
	go();
	assert.equal(await done, true);
	assert.deepEqual(o.state, { ready: true, missing: false, have: image + kernel + runtime, all: image + kernel + runtime, waits: false, noRoom: false });
	assert.deepEqual(pauses, [5000, 10_000]);

	// The drive lost a chunk of the image, or it never came.
	o.stats(stats(false, 1, 4, 8));
	assert.deepEqual([o.state.ready, o.state.waits, o.state.have], [false, true, image + kernel + runtime], "a piece is asked again: the number does not go back");
});

test("another machine in the tab begins anew, and an end stops the tries", async () => {
	const { release: r } = await release(), content = new Content({ page: new URL("http://site/"), pauses: [], caches: new MemCaches(), root: asRoot(new MemDir()), fetch: async () => new Response("", { status: 404 }) });
	const o = new Offline({ shell: async () => true, log: () => {} }), first = o.keep(content, r, r.systems.test!);
	await settle();
	const second = o.keep(content, r, r.systems.test!);
	assert.equal(await first, false);
	await settle();
	o.end();
	assert.equal(await second, false);
	assert.equal(o.state.ready, false);
});

test("a kernel recovered online can start offline after the page reports ready", async () => {
	const { release: r, files } = await release(), s = r.systems.test!, kernel = part(r, s.kernel);
	const page = new URL("http://site/"), caches = new MemCaches(), good = site(files);
	let connected = true;
	const visit = () => new Content({ page, caches, pauses: [], fetch: async (u, i) => {
		if (i?.cache === "only-if-cached") return new Response(null, { status: 504 });
		if (!connected) throw new TypeError("disconnected");
		return good(u, i);
	} });
	const online = visit();
	await online.keep(kernel);
	await online.keep(part(r, s.runtime));
	const cache = await caches.open(CACHE);
	await cache.put(new URL(`c/${s.kernel}/${kernel.files[0]}`, page).href, new Response(new Uint8Array(0), { headers: { "content-type": "application/wasm" } }));
	assert.ok(await online.wasm(kernel) instanceof WebAssembly.Module);
	const offline = new Offline({ shell: async () => true, log: () => {} });
	try {
		assert.equal(await offline.keep(online, r, s), true);
		offline.stats(stats(true, 1, 1));
		assert.equal(offline.state.ready, true);
		connected = false;
		assert.ok(await visit().wasm(kernel) instanceof WebAssembly.Module);
	} finally { offline.end(); }
});

test("online startup survives a full cache but cannot certify its damaged kernel", async () => {
	const { release: r, files } = await release(), s = r.systems.test!, kernel = part(r, s.kernel);
	const page = new URL("http://site/"), storage = new MemCaches(), cache = await storage.open(CACHE), good = site(files);
	let full = false;
	const put = cache.put.bind(cache);
	cache.put = async (key, response) => {
		if (full) throw new DOMException("full", "QuotaExceededError");
		await put(key, response);
	};
	const c = new Content({ page, pauses: [], caches: { open: async () => cache }, fetch: (u, i) => i?.cache === "only-if-cached" ? Promise.resolve(new Response(null, { status: 504 })) : good(u, i) });
	await c.keep(kernel);
	await c.keep(part(r, s.runtime));
	await cache.put(new URL(`c/${s.kernel}/${kernel.files[0]}`, page).href, new Response(new Uint8Array(0)));
	full = true;
	assert.ok(await c.wasm(kernel) instanceof WebAssembly.Module);
	let paused = false;
	const o = new Offline({ shell: async () => true, log: () => {}, pause: async (_ms, signal) => {
		paused = true;
		await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
	} });
	const keeping = o.keep(c, r, s);
	try {
		o.stats(stats(true, 1, 1));
		await until(() => paused || o.state.ready);
		assert.equal(o.state.ready, false);
		assert.equal(o.state.waits, true);
		full = false;
		o.retry();
		assert.equal(await keeping, true);
		assert.equal(o.state.ready, true);
	} finally { o.end(); }
});

test("what is known of one machine does not count for the next one", async () => {
	const { release: r, files } = await release(), content = new Content({ page: new URL("http://site/"), pauses: [], caches: new MemCaches(), root: asRoot(new MemDir()), fetch: site(files) });
	const o = new Offline({ shell: async () => true, log: () => {} });
	o.stats(stats(true, 4, 4));
	assert.equal(await o.keep(content, r, r.systems.test!), true);
	assert.equal(o.state.ready, false, "the machine has said nothing of its image yet");
	o.stats(stats(true, 4, 4));
	assert.equal(o.state.ready, true);
	assert.equal(await o.keep(content, r, r.systems.test!), true);
	assert.equal(o.state.ready, false);
});

test("the page reports a complete offline copy while an optional pack still loads", async () => {
	const { release: r } = await release(), s = r.systems.test!;
	const content = new Content({ page: new URL("http://site/"), caches: new MemCaches() });
	const started = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
	content.keep = async (p) => {
		if (p.digest === s.packs[0]) {
			started.resolve();
			await finish.promise;
		}
	};
	const o = new Offline({ shell: async () => true, log: () => {} });
	const kept = o.keep(content, r, s);
	try {
		o.stats(stats(true, 4, 4));
		await started.promise;
		await settle();
		assert.equal(o.state.ready, true);
		assert.equal(o.state.have, o.state.all);
	} finally {
		finish.resolve();
		await kept;
		o.end();
	}
});

test("a pack that does not come holds up nothing", async () => {
	const { release: r, files } = await release(), s = r.systems.test!, get = site(files), content = new Content({ page: new URL("http://site/"), pauses: [], caches: new MemCaches(), root: asRoot(new MemDir()), fetch: async (u, i) => (String(u).includes(s.packs[0]!) ? new Response("", { status: 404 }) : get(u, i)) });
	const o = new Offline({ shell: async () => true, log: () => {} });
	assert.equal(await o.keep(content, r, s), true);
	o.stats(stats(true, 4, 4));
	assert.deepEqual([o.state.ready, o.state.waits], [true, false]);
});

test("the page speaks of missing parts only when it has looked, and the number never goes back", async () => {
	const { release: r, files } = await release(), s = r.systems.test!, content = new Content({ page: new URL("http://site/"), pauses: [], caches: new MemCaches(), root: asRoot(new MemDir()), fetch: site(files) });
	let settled = () => {}, shell = false, go = () => {};
	const o = new Offline({ shell: async () => shell, log: () => {}, settle: () => new Promise((n) => (settled = n)), pause: () => new Promise((n) => (go = n)) });
	const done = o.keep(content, r, s), all = r.parts[s.image]!.bytes + r.parts[s.kernel]!.bytes + r.parts[s.runtime]!.bytes;
	// A later visit: the image is here, and nobody has looked at the other parts yet.
	o.stats(stats(true, 4, 4));
	assert.deepEqual([o.state.missing, o.state.ready], [false, false], "it does not know, so it says nothing");
	settled();
	await until(() => o.state.have === all);
	assert.deepEqual([o.state.missing, o.state.ready], [false, false], "only the page itself is not kept yet: no number helps the user");
	o.stats(stats(false, 1, 4));
	assert.deepEqual([o.state.missing, o.state.have], [true, all], "a piece is asked again: the number stays");
	o.stats(stats(true, 4, 4));
	shell = true;
	go();
	await done;
	assert.deepEqual([o.state.missing, o.state.ready], [false, true]);
});
