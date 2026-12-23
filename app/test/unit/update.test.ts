// SPDX-License-Identifier: 0BSD
// The first visit on a host without the headers for isolation.
import assert from "node:assert/strict";
import { test } from "node:test";
import { updatePage } from "../../src/update.ts";

function visit() {
	const installing = Object.assign(new EventTarget(), { state: "installing" });
	const reg = { installing: installing as typeof installing | null, waiting: null, active: null as object | null };
	const serviceWorker = Object.assign(new EventTarget(), {
		controller: null as object | null,
		register: async () => reg,
		ready: new Promise<unknown>(() => {}),
	});
	const storage = new Map<string, string>(), page = { reloads: 0 };
	Object.defineProperty(globalThis, "navigator", { configurable: true, value: { serviceWorker } });
	Object.assign(globalThis, {
		crossOriginIsolated: false, isSecureContext: true,
		sessionStorage: {
			getItem: (key: string) => storage.get(key) ?? null,
			setItem: (key: string, value: string) => storage.set(key, value),
			removeItem: (key: string) => storage.delete(key),
		},
		location: { reload: () => { page.reloads++; } },
	});
	return { reg, installing, serviceWorker, page };
}

test("a service worker that cannot be installed does not hold up the page", { timeout: 5000 }, async () => {
	const { installing, page } = visit();
	const got = updatePage("build");
	await new Promise((r) => setImmediate(r));
	installing.state = "redundant";
	installing.dispatchEvent(new Event("statechange"));
	assert.equal(await got, false);
	assert.equal(page.reloads, 0);
});

test("an install that already failed goes straight to the browser checks", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	for (const missing of [false, true]) {
		const { reg, installing, page } = visit();
		installing.state = "redundant";
		if (missing) reg.installing = null;
		let result: boolean | undefined;
		const done = updatePage("build").then((r) => { result = r; });
		await new Promise((r) => setImmediate(r));
		const beforeTimeout = result;
		t.mock.timers.tick(15_000);
		await done;
		assert.equal(beforeTimeout, false, missing ? "empty registration" : "redundant worker");
		assert.equal(page.reloads, 0);
	}
});

test("after the host repairs the same build, the tab can reload once for isolation", async () => {
	const { installing, reg, serviceWorker, page } = visit();
	const first = updatePage("build");
	await new Promise((r) => setImmediate(r));
	installing.state = "redundant";
	installing.dispatchEvent(new Event("statechange"));
	assert.equal(await first, false);
	assert.equal(page.reloads, 0);

	reg.installing = null;
	reg.active = serviceWorker.controller = { state: "activated" };
	serviceWorker.ready = Promise.resolve(reg);
	assert.equal(await updatePage("build"), true);
	assert.equal(page.reloads, 1);
	assert.equal(await updatePage("build"), false);
	assert.equal(page.reloads, 1);
});
