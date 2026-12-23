// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { OLD, ORIGIN, worker } from "./sw-world.ts";

test("only the active worker can request takeover of the live build without a machine", async () => {
	const w = await worker();
	let held: LockInfo[] = [], pending: LockInfo[] = [];
	const locks = Object.getOwnPropertyDescriptor(navigator, "locks");
	Object.defineProperty(navigator, "locks", { configurable: true, value: { query: async () => ({ held, pending }) } });
	const request = async (source: object) => {
		const replies: boolean[] = [], ports = [{ postMessage: (ok: boolean) => replies.push(ok), close() {} }];
		let done: Promise<void> | undefined;
		w.on.get("message")!({ data: "check-navigation", source, ports, waitUntil: (p: Promise<void>) => { done = p; } });
		await done;
		return replies;
	};
	try {
		assert.deepEqual(await request({}), []);
		held = [{ name: "bunix-machine-1" }];
		assert.deepEqual(await request(w.registration.active), [false]);
		pending = held;
		held = [];
		assert.deepEqual(await request(w.registration.active), [false]);
		pending = [];
		w.site.manifest = JSON.stringify({ format: 1, build: OLD });
		assert.deepEqual(await request(w.registration.active), [false]);
		assert.equal(w.site.skips, 0);
		w.site.manifest = "";
		assert.deepEqual(await request(w.registration.active), [true]);
		assert.equal(w.site.skips, 1);
	} finally {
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
