// SPDX-License-Identifier: 0BSD
// Startup and updates with a service worker registration.
import assert from "node:assert/strict";
import { test } from "node:test";
import { updatePage } from "../../src/update.ts";

function visit() {
	const installing = Object.assign(new EventTarget(), { state: "installing" });
	const reg = { installing: installing as typeof installing | null, waiting: null as { postMessage(data: unknown): void } | null, active: null as object | null };
	const serviceWorker = Object.assign(new EventTarget(), {
		controller: null as object | null,
		register: async () => reg,
		ready: new Promise<unknown>(() => {}),
	});
	const storage = new Map<string, string>(), page = { reloads: 0 };
	Object.defineProperty(globalThis, "navigator", { configurable: true, value: { serviceWorker, locks: { query: async () => ({ held: [] }) } } });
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

test("empty machine locks do not let a waiting worker replace another tab's controller", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const { reg, serviceWorker, page } = visit(), messages: unknown[] = [];
	Object.assign(globalThis, { crossOriginIsolated: true });
	serviceWorker.controller = reg.active = { state: "activated" };
	reg.waiting = { postMessage: (m) => messages.push(m) };
	const start = updatePage("build");
	await new Promise((r) => setImmediate(r));
	t.mock.timers.tick(5000);
	assert.equal(await start, false);
	assert.deepEqual(messages, []);
	assert.equal(page.reloads, 0);
});

test("the first navigation through an active worker also works on a host with headers", async () => {
	const { reg, page } = visit();
	Object.assign(globalThis, { crossOriginIsolated: true });
	reg.active = { state: "activated" };
	reg.installing = null;
	assert.equal(await updatePage("build"), true);
	assert.equal(page.reloads, 1);
	assert.equal(await updatePage("build"), false);
	assert.equal(page.reloads, 1);
});

test("a registration that stalls cannot hold startup or reload a machine later", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const { reg, serviceWorker, page } = visit();
	reg.active = { state: "activated" };
	let registered!: () => void;
	serviceWorker.register = () => new Promise((r) => { registered = () => r(reg); });
	let result: boolean | undefined;
	const start = updatePage("build").then((r) => { result = r; });
	await new Promise((r) => setImmediate(r));
	t.mock.timers.tick(15_000);
	await new Promise((r) => setImmediate(r));
	const beforeRegistration = result;
	registered();
	await start;
	assert.equal(beforeRegistration, false);
	assert.equal(page.reloads, 0);
});
