// SPDX-License-Identifier: 0BSD
// Startup and updates with a service worker registration.
import assert from "node:assert/strict";
import { test } from "node:test";
import { updatePage } from "../../src/update.ts";

const workerURL = "https://site.example/bunix/sw.js";

function visit() {
	const installing = Object.assign(new EventTarget(), { state: "installing" });
	const reg = { installing: installing as typeof installing | null, waiting: null as { postMessage(data: unknown): void } | null, active: null as object | null };
	const serviceWorker = Object.assign(new EventTarget(), {
		controller: null as object | null,
		register: async (_url: string) => reg,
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
		location: { href: "https://site.example/bunix/", reload: () => { page.reloads++; } },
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
	reg.active = serviceWorker.controller = { state: "activated", scriptURL: workerURL };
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
	serviceWorker.controller = reg.active = { state: "activated", scriptURL: workerURL };
	reg.waiting = { postMessage: (m) => messages.push(m) };
	const start = updatePage("build");
	await new Promise((r) => setImmediate(r));
	t.mock.timers.tick(5000);
	assert.equal(await start, false);
	assert.deepEqual(messages, []);
	assert.equal(page.reloads, 0);
});

test("an isolated page controlled by the parent site acquires its own worker", async () => {
	const { reg, serviceWorker, page } = visit();
	Object.assign(globalThis, { crossOriginIsolated: true });
	serviceWorker.controller = { scriptURL: "https://site.example/sw.js", state: "activated" };
	reg.active = { scriptURL: workerURL, state: "activated" };
	reg.installing = null;
	assert.equal(await updatePage("build"), true);
	assert.equal(page.reloads, 1);
	serviceWorker.controller = reg.active;
	assert.equal(await updatePage("build"), false);
	assert.equal(page.reloads, 1);
});

test("a nested launcher registers the worker for the site that supplied its entry script", async () => {
	const { serviceWorker, reg, page } = visit();
	location.href = "https://site.example/bunix/w/" + "a".repeat(32) + "/editor/";
	let registered = "";
	serviceWorker.register = async (url) => { registered = url; return reg; };
	Object.assign(globalThis, { crossOriginIsolated: true });
	serviceWorker.controller = reg.active = { state: "activated", scriptURL: workerURL };
	assert.equal(await updatePage("bbbbbbbbbbbb", "https://site.example/bunix/p/bbbbbbbbbbbb/app.js"), false);
	assert.equal(registered, workerURL);
	assert.equal(page.reloads, 0);
});

test("an install still pending at eight seconds cannot reload a page that went on", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const { installing, page } = visit();
	let result: boolean | undefined;
	const start = updatePage("build").then((value) => { result = value; });
	await new Promise((r) => setImmediate(r));
	t.mock.timers.tick(7999);
	await new Promise((r) => setImmediate(r));
	assert.equal(result, undefined);
	t.mock.timers.tick(1);
	await start;
	assert.equal(result, false);
	installing.state = "activated";
	installing.dispatchEvent(new Event("statechange"));
	assert.equal(page.reloads, 0);
	assert.equal(sessionStorage.getItem("bunix.isolate:" + workerURL), null);
});

test("a first visit to a host with headers does not load twice", async () => {
	const { reg, page, serviceWorker } = visit();
	Object.assign(globalThis, { crossOriginIsolated: true });
	assert.equal(await updatePage("build"), false, "while the worker installs");
	reg.active = { state: "activated", scriptURL: workerURL };
	reg.installing = null;
	assert.equal(await updatePage("build"), false, "when it is active");
	serviceWorker.controller = reg.active;
	assert.equal(await updatePage("build"), false, "at the next visit");
	assert.equal(page.reloads, 0);
});

test("two different wrong builds get one retry even if the update check stalls", { timeout: 2000 }, async () => {
	const { page, serviceWorker } = visit(), script = "https://site.example/p/aaaaaaaaaaaa/app.js";
	Object.assign(serviceWorker, { getRegistration: () => new Promise(() => {}) });
	assert.equal(await updatePage("bbbbbbbbbbbb", script), true);
	await assert.rejects(updatePage("cccccccccccc", script), { code: "protocol" });
	assert.equal(page.reloads, 1);
});

test("a blocked retry marker reports the mismatched builds without a reload", async () => {
	const { page } = visit();
	sessionStorage.setItem = () => { throw new Error("storage disabled"); };
	await assert.rejects(updatePage("bbbbbbbbbbbb", "https://site.example/p/aaaaaaaaaaaa/app.js"), { code: "protocol" });
	assert.equal(page.reloads, 0);
});

test("a consistent page clears the build mismatch from the previous navigation", async () => {
	const { page, serviceWorker } = visit();
	Object.assign(globalThis, { crossOriginIsolated: true });
	serviceWorker.controller = { state: "activated", scriptURL: workerURL };
	sessionStorage.setItem("bunix.build:" + workerURL, "aaaaaaaaaaaa");
	assert.equal(await updatePage("bbbbbbbbbbbb"), false);
	assert.equal(sessionStorage.getItem("bunix.build:" + workerURL), null);
	assert.equal(page.reloads, 0);
});

test("a registration that stalls cannot hold startup or reload a machine later", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const { reg, serviceWorker, page } = visit();
	reg.active = { state: "activated", scriptURL: workerURL };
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

test("the menu receives install events sent while the first screen loads", async () => {
	try {
		for (const installedEarly of [false, true]) {
			const events = new EventTarget();
			Object.defineProperty(globalThis, "window", { configurable: true, value: events });
			const { watchInstall } = await import(`../../src/update.ts?early=${installedEarly}`);
			const offer = new Event("beforeinstallprompt", { cancelable: true });
			events.dispatchEvent(offer);
			assert.ok(offer.defaultPrevented);
			if (installedEarly) events.dispatchEvent(new Event("appinstalled"));
			const seen: (Event | null)[] = [];
			let installs = 0;
			watchInstall({ setInstall: (e: Event | null) => seen.push(e) }, () => installs++);
			assert.deepEqual(seen, [installedEarly ? null : offer]);
			assert.equal(installs, installedEarly ? 1 : 0);
			const later = new Event("beforeinstallprompt", { cancelable: true });
			events.dispatchEvent(later);
			events.dispatchEvent(new Event("appinstalled"));
			assert.deepEqual(seen.slice(1), [later, null]);
			assert.equal(installs, installedEarly ? 2 : 1);
		}
	} finally {
		Reflect.deleteProperty(globalThis, "window");
	}
});

test("two sites in one tab get independent reload attempts", async () => {
	const { reg, page } = visit();
	reg.active = { state: "activated" };
	const build = "aaaaaaaaaaaa";
	const scripts = ["first", "second"].map((path) => `https://site.example/${path}/p/${build}/app.js`);
	for (const script of scripts) {
		assert.equal(await updatePage(build, script), true);
		assert.equal(await updatePage(build, script), false);
	}
	for (const script of scripts) {
		assert.equal(await updatePage("bbbbbbbbbbbb", script), true);
		await assert.rejects(updatePage("bbbbbbbbbbbb", script), { code: "protocol" });
	}
	assert.equal(page.reloads, 4);
});
