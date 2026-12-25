// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { OLD, ORIGIN, pageOf, WORKER, worker } from "./sw-world.ts";

async function request(w: Awaited<ReturnType<typeof worker>>, source: object) {
	const replies: boolean[] = [], ports = [{ postMessage: (ok: boolean) => replies.push(ok), close() {} }];
	let done: Promise<void> | undefined;
	w.on.get("message")!({ data: "check-navigation", source, ports, waitUntil: (p: Promise<void>) => { done = p; } });
	await done;
	return replies;
}

test("only the active worker can request takeover of the live build without a machine", async () => {
	const options = { html: false };
	const w = await worker(options);
	await w.life("install");
	let held: LockInfo[] = [], pending: LockInfo[] = [];
	const locks = Object.getOwnPropertyDescriptor(navigator, "locks");
	Object.defineProperty(navigator, "locks", { configurable: true, value: { query: async () => ({ held, pending }) } });

	try {
		assert.deepEqual(await request(w, {}), []);
		held = [{ name: "bunix-machine-1" }];
		assert.deepEqual(await request(w, w.registration.active), [false]);
		pending = held;
		held = [];
		assert.deepEqual(await request(w, w.registration.active), [false]);
		pending = [];
		w.site.manifest = JSON.stringify({ format: 1, build: OLD });
		assert.deepEqual(await request(w, w.registration.active), [false]);
		assert.equal(w.site.skips, 0);
		w.site.manifest = "";
		const cache = await w.caches.open(await w.current());
		await cache.delete(new Request(new URL(WORKER, ORIGIN)));
		options.html = true;
		assert.deepEqual(await request(w, w.registration.active), [false], "the new shell has lost a required script");
		assert.equal(w.site.skips, 0);
		options.html = false;
		assert.deepEqual(await request(w, w.registration.active), [true]);
		assert.equal(w.site.skips, 1);
		assert.ok(await cache.match(new URL(WORKER, ORIGIN).href));
	} finally {
		if (locks) Object.defineProperty(navigator, "locks", locks);
		else Reflect.deleteProperty(navigator, "locks");
	}
});

test("a failed repair keeps the files written by a second navigation", async (t) => {
	const w = await worker();
	await w.life("install");
	const name = await w.current(), reading = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
	await w.caches.delete(name);
	const fetchFile = globalThis.fetch;
	let first = true;
	t.mock.method(globalThis, "fetch", async (u: string, options: RequestInit) => {
		if (first && u === new URL(WORKER, ORIGIN).href) {
			first = false;
			reading.resolve();
			await resume.promise;
			throw new Error("interrupted read");
		}
		return fetchFile(u, options);
	});
	const locks = Object.getOwnPropertyDescriptor(navigator, "locks");
	Object.defineProperty(navigator, "locks", { configurable: true, value: { query: async () => ({ held: [], pending: [] }) } });
	try {
		const slow = request(w, w.registration.active);
		await reading.promise;
		assert.deepEqual(await request(w, w.registration.active), [true]);
		resume.resolve();
		assert.deepEqual(await slow, [false]);
		assert.ok(await w.caches.match(new URL(WORKER, ORIGIN).href, { cacheName: name }));
	} finally {
		resume.resolve();
		if (locks) Object.defineProperty(navigator, "locks", locks);
		else Reflect.deleteProperty(navigator, "locks");
	}
});

test("a navigation retries its URL after takeover and serves its shell if contact fails", { timeout: 10000 }, async () => {
	const w = await worker();
	await w.life("install");
	const path = "index.html?m=4";
	let count = 0;
	w.registration.waiting = { postMessage(data, [port]) {
		assert.equal(data, "check-navigation");
		count++;
		port!.postMessage(true);
		port!.close();
	} };
	await w.ask("site.json");
	assert.equal(count, 0);
	const redirected = await w.ask(path, "document");
	assert.equal(redirected.status, 307);
	assert.equal(redirected.headers.get("location"), new URL(path, ORIGIN).href);
	assert.equal(count, 1);
	for (const postMessage of [() => { throw new Error("redundant"); }, () => {}]) {
		w.registration.waiting = { postMessage };
		assert.match(await (await w.ask(path, "document")).text(), /app\.js/);
	}
});

test("a wizard stays usable after three deployments and releases its shell on close", async () => {
	const w = await worker();
	await w.life("install");
	const prefix = (await w.current()).slice(0, -12);
	for (const [index, build] of [OLD, "cccccccccccc", "dddddddddddd"].entries()) {
		const c = await w.caches.open(prefix + build);
		await c.put(new URL("installed-at", ORIGIN).href, new Response(String(index + 1)));
		await c.put(new URL(`p/${build}/boot.js`, ORIGIN).href, new Response(build));
	}
	let frozen = false;
	const client = { url: ORIGIN, postMessage(kind: string, [port]: MessagePort[]) {
		assert.equal(kind, "shell-build");
		if (!frozen) port!.postMessage(OLD);
		port!.close();
	} };
	w.windows.push(client);
	await w.life("activate");
	assert.equal(await (await w.ask(`p/${OLD}/boot.js`)).text(), OLD);
	frozen = true;
	await w.life("activate");
	assert.ok((await w.caches.keys()).includes(prefix + OLD));
	w.windows.pop();
	await w.life("activate");
	assert.ok(!(await w.caches.keys()).includes(prefix + OLD));
});

test("the kept page is the one of the build, also when the host put a script into the copy of the browser", async () => {
	const w = await worker({ injected: true });
	await w.life("install");
	assert.equal(await (await w.ask("")).text(), pageOf());
});
