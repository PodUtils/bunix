// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { Content, partDigest, silentMs } from "../../src/content.ts";
import { digestOf, part, pieceName } from "../../src/release.ts";
import { asRoot, MemCaches, MemDir, release, settle, site } from "./fakes.ts";

const PAGE = new URL("http://site/");
function content(files: Map<string, Uint8Array<ArrayBuffer>>, o: { mirrors?: string[]; root?: MemDir; caches?: MemCaches; sent?: string[]; pauses?: number[] } = {}) {
	return new Content({ page: PAGE, pauses: o.pauses ?? [], mirrors: o.mirrors, fetch: site(files, o.sent), caches: o.caches ?? new MemCaches(), root: asRoot(o.root ?? new MemDir()) });
}

test("what a machine or the page needs stays, and only the rest goes", async () => {
	const old = await release({ pack2: "pack one b" }), now = await release({ kernel: "kernel 2", pack2: "pack one b" }), root = new MemDir(), c = content(new Map([...old.files, ...now.files]), { root });
	for (const r of [old, now]) {
		await c.release(r.name);
		for (const [d, p] of Object.entries(r.release.parts)) if (p.role !== "image") await c.keep({ ...p, digest: d });
	}
	const store = await root.getDirectoryHandle("images", { create: true });
	for (const d of [old.release.systems.test!.image, "f".repeat(64)]) await store.getDirectoryHandle(d, { create: true });
	const needed = new Set([now.name, ...Object.keys(now.release.parts)]), gone = await c.collect(async () => needed);
	assert.deepEqual(gone!.sort(), [old.name, old.release.systems.test!.kernel, "f".repeat(64)].sort());
	// Both packs of the build are still here (the old page kept only the last one).
	for (const d of now.release.systems.test!.packs) assert.ok(await c.has(part(now.release, d)));
	assert.deepEqual([...store.dirs.keys()], [now.release.systems.test!.image]);
});

test("a kept part is good whatever its address was", async () => {
	const r = await release(), caches = new MemCaches(), files = new Map([...r.files].map(([p, b]) => [`mirror/${p}`, b]));
	const p = part(r.release, r.release.systems.test!.packs[0]!);
	await content(files, { mirrors: ["http://site/mirror"], caches }).keep(p);
	const sent: string[] = [], here = content(new Map(), { caches, sent });
	assert.ok(await here.has(p));
	assert.match(new TextDecoder().decode(await here.bytes(p, p.files[0]!)), /pack 1$/);
	assert.deepEqual(sent, []);
});

test("wrong bytes are not kept", async () => {
	const r = await release(), p = part(r.release, r.release.systems.test!.kernel), c = content(new Map([...r.files].map(([k, b]) => [k, new Uint8Array(b.length)])));
	await assert.rejects(c.keep(p), { code: "content-damaged" });
	assert.equal(await c.has(p), false);
	await assert.rejects(c.release(r.name), { code: "content-damaged" });
});

test("a returning machine recovers the named release when its cached manifest belongs to another build", async () => {
	const wanted = await release(), other = await release({ kernel: "another kernel" });
	const caches = new MemCaches(), cache = await caches.open("bunix-parts");
	const key = `http://site/c/${wanted.name}/release.json`;
	await cache.put(key, new Response(other.files.get(`c/${other.name}/release.json`)!));
	const recovered = await content(wanted.files, { caches }).release(wanted.name);
	assert.deepEqual(recovered, wanted.release);
	assert.equal(await digestOf(await (await cache.match(key))!.arrayBuffer()), wanted.name);
	assert.deepEqual(await content(new Map(), { caches }).release(wanted.name), wanted.release);
});

test("a full cache still delivers the verified runtime file after its stored copy loses bytes", async () => {
	const r = await release(), runtime = part(r.release, r.release.systems.test!.runtime);
	const cache = await new MemCaches().open("bunix-parts");
	const c = new Content({ page: PAGE, pauses: [], fetch: site(r.files), caches: { open: async () => cache } });
	await c.keep(runtime);
	const path = `c/${runtime.digest}/codec.wasm`, key = new URL(path, PAGE).href;
	await cache.put(key, new Response(new Uint8Array(0)));
	cache.put = async () => { throw new DOMException("full", "QuotaExceededError"); };
	assert.equal(await c.has(runtime), true);
	assert.equal(await c.sound(runtime), false);
	await assert.rejects(c.keep(runtime, true), { name: "QuotaExceededError" });
	assert.deepEqual(new Uint8Array(await c.bytes(runtime, "codec.wasm")), r.files.get(path));
	assert.equal(await c.sound(runtime), false);
});

test("a mirror without the file, or with a page of text, is passed over", async () => {
	const r = await release(), sent: string[] = [], c = content(r.files, { mirrors: ["http://other/x/"], sent });
	assert.equal((await c.release(r.name)).title, "kernel 1");
	assert.deepEqual(sent.map((u) => new URL(u).host), ["other", "site"]);
	await assert.rejects(content(new Map()).release(r.name), { code: "content-missing" });
});

test("a part has one name, also in pieces", async () => {
	const b = new TextEncoder().encode("0123456789"), cut = (from: number, to: number) => b.slice(from, to).buffer;
	assert.equal(await partDigest([[pieceName(0, 1 << 20), cut(0, 6)], [pieceName(1, 1 << 20), cut(6, 10)]]), await digestOf(b));
	assert.equal(await partDigest([["a", cut(0, 5)], ["b", cut(5, 10)]]), await partDigest([["b", cut(5, 10)], ["a", cut(0, 5)]]));
	assert.notEqual(await partDigest([["a", cut(0, 5)], ["b", cut(5, 10)]]), await partDigest([["b", cut(0, 5)], ["a", cut(5, 10)]]));
});

test("a kernel with wrong bytes is not used, and the right one of a second answer is", async () => {
	// Both are modules that V8 takes, and they have one length: only the hash tells them apart.
	const head = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 0, 2, 1], good = new Uint8Array([...head, 65]), bad = new Uint8Array([...head, 66]), d = await digestOf(good), p = { role: "kernel" as const, need: "prompt" as const, bytes: 12, files: ["k.wasm"], digest: d };
	let n = 0;
	const get = (first: number): typeof fetch => async () => new Response(n++ < first ? bad : good, { headers: { "content-type": "application/wasm" } });
	const c = (f: typeof fetch) => new Content({ page: PAGE, pauses: [], fetch: f, caches: new MemCaches(), root: asRoot(new MemDir()) });
	assert.ok(await c(get(0)).wasm(p) instanceof WebAssembly.Module);
	n = 0;
	assert.ok(await c(get(1)).wasm(p) instanceof WebAssembly.Module);
	assert.equal(n, 2);
	n = 0;
	await assert.rejects(c(get(9)).wasm(p), { code: "content-damaged" });
});

test("a cache read error still allows startup from a verified kernel", async () => {
	const r = await release(), kernel = part(r.release, r.release.systems.test!.kernel);
	const caches = new MemCaches(), cache = await caches.open("bunix-parts"), sent: string[] = [];
	caches.open = async () => cache;
	cache.match = async () => { throw new DOMException("cannot read the cache", "UnknownError"); };
	const path = `c/${kernel.digest}/${kernel.files[0]}`, online = content(r.files, { caches, sent });
	assert.ok(new WebAssembly.Instance(await online.wasm(kernel)) instanceof WebAssembly.Instance);
	assert.deepEqual(sent, [new URL(path, PAGE).href]);
	const wrong = content(new Map([[path, new Uint8Array(kernel.bytes)]]), { caches });
	await assert.rejects(wrong.wasm(kernel), { code: "content-damaged" });
});

test("a kept kernel starts while the site stays silent", async () => {
	const r = await release(), p = part(r.release, r.release.systems.test!.kernel), caches = new MemCaches();
	await content(r.files, { caches }).keep(p);
	const silent = Promise.withResolvers<Response>();
	silent.promise.catch(() => {});
	const c = new Content({ page: PAGE, caches, fetch: (_url, init) => {
		init?.signal?.addEventListener("abort", () => silent.reject(init.signal!.reason), { once: true });
		return silent.promise;
	} });
	let timer: ReturnType<typeof setTimeout> | undefined;
	const module = c.wasm(p);
	try {
		const deadline = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error("the kept kernel waited for the network")), 2000); });
		const ready = await Promise.race([module, deadline]);
		assert.ok(new WebAssembly.Instance(ready) instanceof WebAssembly.Instance);
	} finally {
		clearTimeout(timer);
		silent.reject(new TypeError("connection closed"));
		await module.catch(() => {});
	}
});

test("a slow PC gets the kernel from the HTTP cache, which has the compiled code, and does not compile it again", async (t) => {
	const bytes = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]), p = { role: "kernel" as const, need: "prompt" as const, bytes: 8, files: ["k.wasm"], digest: await digestOf(bytes) }, caches = new MemCaches();
	const type = { headers: { "content-type": "application/wasm" } }, slow = () => new Response(new ReadableStream({ async pull(x) {
		await new Promise((go) => setTimeout(go, 400));
		x.enqueue(bytes);
		x.close();
	} }), type);
	await new Content({ page: PAGE, pauses: [], caches, root: asRoot(new MemDir()), fetch: async () => new Response(bytes, type) }).keep(p);
	const compiles = t.mock.method(WebAssembly, "compileStreaming"), asked: unknown[] = [];
	const c = new Content({ page: PAGE, pauses: [], caches, root: asRoot(new MemDir()), fetch: async (_, i) => { asked.push(i?.cache); return slow(); } });
	assert.ok(await c.wasm(p) instanceof WebAssembly.Module);
	assert.deepEqual([asked, compiles.mock.callCount()], [["only-if-cached"], 1], "only the copy of the HTTP cache");
});

test("the start reads no kept file only to compare it", async (t) => {
	const r = await release(), p = part(r.release, r.release.systems.test!.runtime), caches = new MemCaches(), c = new Content({ page: PAGE, pauses: [], caches, root: asRoot(new MemDir()), fetch: site(r.files) });
	await c.keep(p);
	const read = t.mock.method(Response.prototype, "arrayBuffer"), body = t.mock.getter(Response.prototype, "body");
	await c.keep(p);
	assert.deepEqual([read.mock.callCount(), body.mock.callCount()], [0, 0]);
	await c.keep(p, true);
	assert.ok(read.mock.callCount() + body.mock.callCount() > 0, "with the comparison it reads them");
});

test("a stalled HTTP cache body gives way to the kept kernel", async () => {
	const r = await release(), p = part(r.release, r.release.systems.test!.kernel), caches = new MemCaches();
	await content(r.files, { caches }).keep(p);
	let ended = false, asked = 0;
	const c = new Content({ page: PAGE, caches, fetch: async (_u, init) => {
		assert.equal(init?.cache, "only-if-cached");
		assert.equal(init.mode, "same-origin");
		asked++;
		return new Response(new ReadableStream({ start(controller) {
			controller.enqueue(Uint8Array.of(0));
			init.signal!.addEventListener("abort", () => {
				ended = true;
				controller.error(init.signal!.reason);
			}, { once: true });
		} }), { headers: { "content-type": "application/wasm" } });
	} });
	const module = await c.wasm(p);
	assert.ok(new WebAssembly.Instance(module) instanceof WebAssembly.Instance);
	assert.equal(asked, 1);
	assert.equal(ended, true);
});

test("a part is used only with its hash, also a single file of it", async () => {
	const r = await release(), p = part(r.release, r.release.systems.test!.runtime), sent: string[] = [], wrong = new Map([...r.files].map(([k, b]) => [k, new Uint8Array(b.length)]));
	await assert.rejects(content(wrong, { sent }).bytes(p, "codec.wasm"), { code: "content-damaged" });
	assert.equal(sent.length, 2, "asked again without the HTTP cache");
	// A mirror with wrong bytes is passed over, and one with a wrong type does not decide the type.
	const both = new Map([...r.files, ...[...wrong].map(([k, b]) => [`mirror/${k}`, b] as const)]), kept = new MemCaches();
	assert.match(new TextDecoder().decode(await content(both, { mirrors: ["http://site/mirror/"], caches: kept }).bytes(p, "codec.wasm")), /runtime 1$/);
	assert.equal((await (await kept.open("bunix-parts")).match(`http://site/c/${p.digest}/codec.wasm`))!.headers.get("content-type"), "application/wasm");
	const caches = new MemCaches(), c = content(r.files, { caches });
	assert.match(new TextDecoder().decode(await c.bytes(p, "codec.wasm")), /runtime 1$/);
	assert.ok(await content(new Map(), { caches }).has(p), "it is kept");
	await assert.rejects(c.bytes(p, "other.js"), { code: "content-missing" });
});

test("a clean-up removes nothing while an import looks for its parts", async () => {
	const r = await release(), c = content(r.files), p = part(r.release, r.release.systems.test!.kernel);
	await c.keep(p);
	await c.hold(async () => {
		assert.equal(await c.collect(async () => new Set()), null);
		assert.ok(await c.has(p));
	});
	assert.deepEqual(await c.collect(async () => new Set()), [p.digest]);
});

test("a mirror that never answers does not hold up a start", { timeout: 40_000 }, async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const r = await release(), good = site(r.files), c = new Content({ page: PAGE, mirrors: ["http://dead/"], caches: new MemCaches(), root: asRoot(new MemDir()), fetch: (u, o) => (String(u).startsWith("http://dead/")
		? new Promise((_, no) => o!.signal!.addEventListener("abort", () => no(o!.signal!.reason))) : good(u, o)) });
	const got = c.release(r.name);
	await settle();
	t.mock.timers.tick(20_000);
	assert.equal((await got).title, "kernel 1");
});

test("when the site has a fault for one part, the spare place has it", async () => {
	const r = await release(), p = part(r.release, r.release.systems.test!.kernel), files = new Map([...r.files].map(([k, b]) => [`r/${k}`, b])), sent: string[] = [];
	const c = new Content({ page: PAGE, spare: ["r/"], fetch: site(files, sent), caches: new MemCaches(), root: asRoot(new MemDir()) });
	await c.keep(p);
	assert.ok(await c.has(p));
	assert.deepEqual(sent.map((u) => new URL(u).pathname), [`/c/${p.digest}/unkernel.wasm`, `/r/c/${p.digest}/unkernel.wasm`]);
});

test("a responding site can recover while the browser reports no internet", async () => {
	const { release: r, files } = await release(), s = r.systems.test!, good = site(files);
	let tries = 0;
	const c = new Content({ page: PAGE, pauses: [1], caches: new MemCaches(), fetch: async (u, i) => ++tries === 1 ? new Response("", { status: 503 }) : good(u, i) });
	const before = Object.getOwnPropertyDescriptor(navigator, "onLine");
	Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
	try {
		await c.keep({ ...r.parts[s.kernel]!, digest: s.kernel });
		assert.equal(tries, 2);
	} finally {
		if (before) Object.defineProperty(navigator, "onLine", before);
		else Reflect.deleteProperty(navigator, "onLine");
	}
});

test("a part with a fault for some time is asked again after pauses, but not when there is no internet or a kept copy", async () => {
	const r = await release(), p = part(r.release, r.release.systems.test!.kernel), good = site(r.files), caches = new MemCaches();
	for (const answer of [() => new Response("", { status: 500 }), () => new Response("", { status: 404 }), () => new Response(new Uint8Array(3)), () => { throw new TypeError("Failed to fetch"); }]) {
		let n = 0;
		const c = new Content({ page: PAGE, spare: ["r/"], pauses: [1, 1, 1], caches: new MemCaches(), root: asRoot(new MemDir()), fetch: async (u, i) => (++n <= 4 ? answer() : good(u, i)) });
		await c.keep(p);
		assert.ok(await c.has(p));
	}
	const none = (pauses: number[]) => new Content({ page: PAGE, pauses, caches, root: asRoot(new MemDir()), fetch: async () => { throw new TypeError("Failed to fetch"); } });
	await content(r.files, { caches }).keep(p);
	const t0 = performance.now();
	assert.ok(await none([10_000]).wasm(p) instanceof WebAssembly.Module, "the kept copy, at once");
	assert.ok(performance.now() - t0 < 5000);
});

test("retry ends a silent request and starts another one", async () => {
	const r = await release(), p = part(r.release, r.release.systems.test!.kernel), good = site(r.files);
	const started = Promise.withResolvers<void>();
	let tries = 0, ended = false;
	const c = new Content({ page: PAGE, caches: new MemCaches(), pauses: [60_000], fetch: async (u, i) => {
		if (++tries > 1) return good(u, i);
		started.resolve();
		return new Promise((_, reject) => i!.signal!.addEventListener("abort", () => {
			ended = true;
			reject(i!.signal!.reason);
		}, { once: true }));
	} });
	const kept = c.keep(p);
	await started.promise;
	c.retry();
	await kept;
	assert.equal(ended, true);
	assert.equal(tries, 2);
	assert.equal(await c.has(p), true);
});

test("retry ends the pause after a failed request", async () => {
	const r = await release(), p = part(r.release, r.release.systems.test!.kernel), good = site(r.files);
	let tries = 0;
	const c = new Content({ page: PAGE, caches: new MemCaches(), pauses: [60_000], fetch: async (u, i) => ++tries === 1 ? new Response("", { status: 503 }) : good(u, i) });
	const kept = c.keep(p);
	await settle();
	assert.equal(tries, 1);
	c.retry();
	await kept;
	assert.equal(tries, 2);
});

test("the page knows for how long the site sends nothing", async () => {
	const r = await release(), p = part(r.release, r.release.systems.test!.kernel), good = site(r.files);
	let go: () => void = () => {};
	const c = new Content({ page: PAGE, pauses: [], caches: new MemCaches(), root: asRoot(new MemDir()), fetch: async (u, i) => (await new Promise<void>((r) => (go = r)), good(u, i)) });
	assert.equal(silentMs(), 0);
	const k = c.keep(p);
	await new Promise((r) => setTimeout(r, 120));
	assert.ok(silentMs() > 80, `${silentMs()}`);
	go();
	await k;
	assert.equal(silentMs(), 0);

	// A new try, or an answer without the file, is not a sign of life.
	const bad = new Content({ page: PAGE, pauses: [60, 60, 60], caches: new MemCaches(), root: asRoot(new MemDir()), fetch: async () => new Response("", { status: 500 }) }).keep(p);
	bad.catch(() => {});
	await new Promise((r) => setTimeout(r, 150));
	assert.ok(silentMs() > 120, `${silentMs()}`);
	await assert.rejects(bad);
	assert.equal(silentMs(), 0);
});

test("the byte limit for a multi-file part covers all its responses together", async () => {
	const files: [string, ArrayBuffer][] = ["codec.wasm", "cpu.js", "vm.js"].map((name, i) => [name, Uint8Array.of(i).buffer]);
	const p = { digest: await partDigest(files), role: "runtime" as const, need: "prompt" as const, files: files.map(([name]) => name), bytes: 3 };
	const paths: string[] = [];
	const c = new Content({ page: PAGE, spare: ["r/"], pauses: [], caches: new MemCaches(), fetch: async (u) => {
		const url = new URL(String(u)), name = url.pathname.split("/").at(-1)!;
		if (url.pathname.startsWith("/r/")) return new Response(files.find(([f]) => f === name)![1]);
		paths.push(name);
		return new Response(new Uint8Array(p.bytes));
	} });
	await c.keep(p);
	assert.deepEqual(paths, p.files.slice(0, 2));
	assert.equal(await c.has(p), true);
});

test("an answer that does not end is left when it is longer than the part", async () => {
	const r = await release(), p = part(r.release, r.release.systems.test!.runtime), good = site(r.files);
	let sent = 0;
	const c = new Content({ page: PAGE, spare: ["r/"], pauses: [], caches: new MemCaches(), root: asRoot(new MemDir()), fetch: async (u, i) => {
		if (new URL(String(u)).pathname.startsWith("/r/")) return good(String(u).replace("/r/", "/"), i);
		return new Response(new ReadableStream({ pull(x) { x.enqueue(new Uint8Array(1000)); sent += 1000; } }));
	} });
	await c.keep(p);
	assert.ok(await c.has(p));
	assert.ok(sent < p.bytes * p.files.length + 10_000, `${sent} bytes of ${p.bytes}`);
});
