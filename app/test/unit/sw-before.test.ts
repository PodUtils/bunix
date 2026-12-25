// SPDX-License-Identifier: 0BSD
// The step from the version of 24 December (build 7035c94f249f): its page asks
// the new worker in its own way, and its cache has another name.
import assert from "node:assert/strict";
import { test } from "node:test";
import { OLD, ORIGIN, RELEASE, worker } from "./sw-world.ts";

test("a page of the version before gets this one, but never while a tab has a machine or waits for one", async () => {
	const w = await worker(), locks = Object.getOwnPropertyDescriptor(navigator, "locks");
	let held: object[] = [], pending: object[] = [], done: Promise<unknown> = Promise.resolve();
	Object.defineProperty(navigator, "locks", { configurable: true, value: { query: async () => ({ held, pending }) } });
	const asks = async () => {
		w.on.get("message")!({ data: "take-over", waitUntil: (p: Promise<unknown>) => (done = p) });
		await done;
		return w.site.skips;
	};
	try {
		await w.life("install");
		held = [{ name: "bunix-machine-1" }];
		assert.equal(await asks(), 0, "another tab has a machine");
		[held, pending] = [[], held];
		assert.equal(await asks(), 0, "another tab waits for one");
		pending = [];
		const live = w.site.manifest;
		w.site.manifest = JSON.stringify({ format: 1, build: OLD, release: RELEASE, shell: [] });
		assert.equal(await asks(), 0, "the host has another build now");
		w.site.manifest = live;
		assert.equal(await asks(), 1);
	} finally {
		if (locks) Object.defineProperty(navigator, "locks", locks);
		else delete (navigator as { locks?: unknown }).locks;
	}
});

test("an open page of the version before gets its scripts from its own cache, until it is closed", async () => {
	const w = await worker(), path = `p/${OLD}/files-worker.js`;
	await w.life("install");
	for (const [prefix, text] of [["bunix-page-", "not this"], ["bunix-shell-", "its own"]] as const) await (await w.caches.open(prefix + OLD)).put(new URL(path, ORIGIN).href, new Response(text));
	assert.equal(await (await w.ask(path)).text(), "its own");
	// Such a page does not say its build, so its files stay.
	w.windows.push({ url: ORIGIN, postMessage: (_: string, [port]: MessagePort[]) => port!.postMessage(null) } as never);
	await w.life("activate");
	assert.ok((await w.caches.keys()).includes(`bunix-shell-${OLD}`));
	w.windows.length = 0;
	await w.life("activate");
	assert.deepEqual((await w.caches.keys()).filter((k) => k !== `bunix-page-${OLD}`), [await w.current()]);
});
