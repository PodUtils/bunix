// SPDX-License-Identifier: 0BSD
// Startup and updates with a service worker registration.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { digestOf } from "../../src/release.ts";
import { MemCaches } from "./fakes.ts";
import { BUILD, OLD, ORIGIN, worker } from "./sw-world.ts";
import { shellKept, updatePage } from "../../src/update.ts";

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
		assert.equal(result, false, missing ? "empty registration" : "redundant worker");
		t.mock.timers.tick(15_000);
		await done;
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
	assert.equal(result, false);
	registered();
	await start;
	assert.equal(page.reloads, 0);
});

test("the entry answers its build while startup is still waiting for site.json", async () => {
	const { serviceWorker } = visit(), url = `${ORIGIN}p/${OLD}/app.js`;
	const bundle = buildSync({ entryPoints: [fileURLToPath(new URL("../../src/update.ts", import.meta.url))], bundle: true,
		write: false, format: "esm", define: { "import.meta.url": JSON.stringify(url) } });
	await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0]!.contents).toString("base64"));
	let reply: unknown;
	serviceWorker.dispatchEvent(Object.assign(new Event("message"), { data: "shell-build", ports: [{ postMessage: (v: unknown) => { reply = v; } }] }));
	assert.equal(reply, OLD);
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

test("keys typed while the worker installs survive activation", async () => {
	const { installing, page } = visit(), list: { keys: string }[] = [];
	Object.assign(globalThis, { bunixKeys: { list } });
	try {
		const start = updatePage("build");
		await new Promise((resolve) => setImmediate(resolve));
		list.push({ keys: "pwd" });
		installing.state = "activated";
		installing.dispatchEvent(new Event("statechange"));
		assert.equal(await start, false);
		assert.equal(page.reloads, 0);
		assert.deepEqual(list, [{ keys: "pwd" }]);
	} finally {
		Reflect.deleteProperty(globalThis, "bunixKeys");
	}
});

test("a build mismatch reports the error in place when a paste is waiting", async () => {
	const { page } = visit(), list = [{ paste: "pwd" }];
	Object.assign(globalThis, { bunixKeys: { list } });
	try {
		await assert.rejects(updatePage("bbbbbbbbbbbb", "https://site.example/p/aaaaaaaaaaaa/app.js"), { code: "protocol" });
		assert.equal(page.reloads, 0);
		assert.deepEqual(list, [{ paste: "pwd" }]);
	} finally {
		Reflect.deleteProperty(globalThis, "bunixKeys");
	}
});

test("an old page repairs its missing script only with bytes from its own build", async (t) => {
	const store = new MemCaches(), first = await worker({}, OLD, store);
	await first.life("install");
	await first.life("activate");
	const path = `p/${OLD}/probe-worker.js`, key = new URL(path, ORIGIN).href;
	const old = await first.caches.open(await first.current());
	await old.delete(new Request(key));
	const next = await worker({}, BUILD, store);
	await next.life("install");
	await next.life("activate");
	let body = "/* another build */", reads = 0;
	t.mock.method(globalThis, "fetch", async () => {
		reads++;
		return new Response(body, { headers: { "content-type": "text/javascript" } });
	});
	const wrong = await next.ask(path, "worker").catch(() => undefined);
	assert.ok(!wrong?.ok, "a replacement from a different build must fail");
	assert.equal(await old.match(key), undefined);
	body = "export {};";
	const writes: Promise<unknown>[] = [];
	assert.equal(await (await next.ask(path, "worker", writes)).text(), body);
	await Promise.all(writes);
	assert.equal(await (await old.match(key))?.text(), body);
	const before = reads;
	assert.equal(await (await next.ask(path, "worker")).text(), body);
	assert.equal(reads, before);
});

test("a saved machine finds its release in a retained shell of this registration", async () => {
	const w = await worker({ offline: () => true });
	const text = '{"title":"saved machine"}', digest = await digestOf(new TextEncoder().encode(text));
	const path = `c/${digest}/release.json`, key = new URL(path, ORIGIN).href;
	const cacheName = (scope: string) => `bunix-site:${encodeURIComponent(scope)}:${OLD}`;
	const sibling = await w.caches.open(cacheName(new URL("sibling/", ORIGIN).href));
	await sibling.put(key, new Response(text));
	assert.ok(!(await w.ask(path).catch(() => undefined))?.ok, "the sibling registration cannot supply this release");
	const old = await w.caches.open(cacheName(ORIGIN));
	await old.put(key, new Response(text, { headers: { "content-type": "application/json" } }));
	w.site.asked.length = 0;
	assert.equal(await (await w.ask(path)).text(), text);
	assert.deepEqual(w.site.asked, []);
});

test("offline readiness follows the active worker as well as the open page", async () => {
	const store = new MemCaches(), page = new URL(ORIGIN);
	const first = await worker({}, OLD, store);
	await first.life("install");
	await first.life("activate");
	const site = await (await fetch(new URL("site.json", page).href)).json();
	const next = await worker({}, BUILD, store);
	await next.life("install");
	await next.life("activate");
	Object.assign(next.caches, { has: async (name: string) => store.all.has(name) });
	const active = { postMessage(data: string, ports: MessagePort[]) {
		next.on.get("message")!({ data, ports, source: { url: ORIGIN }, waitUntil() {} });
	} };
	const reg = { active, scope: ORIGIN };
	Object.defineProperty(globalThis, "navigator", { configurable: true, value: { serviceWorker: { getRegistration: async () => reg } } });
	assert.equal(await shellKept(site.build, page), true);
	const current = await next.caches.open(await next.current()), root = await current.match(ORIGIN);
	await current.delete(new Request(ORIGIN));
	assert.equal(await shellKept(site.build, page), false, "a reload would need the missing root from the active build");
	await current.put(ORIGIN, root!);
	assert.equal(await shellKept(site.build, page), true);
	const previous = await first.caches.open(await first.current());
	await previous.delete(new Request(new URL(`p/${OLD}/probe-worker.js`, page)));
	assert.equal(await shellKept(site.build, page), false, "the open page still needs its own scripts");
});

test("takeover replies before activation waits for the navigation to finish", async (t) => {
	const w = await worker();
	await w.life("install");
	Object.defineProperty(navigator, "locks", { configurable: true, value: { query: async () => ({ held: [], pending: [] }) } });
	const started = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
	t.mock.method(globalThis as unknown as { skipWaiting(): Promise<void> }, "skipWaiting", () => {
		started.resolve();
		return finish.promise;
	});
	const replies: unknown[] = [];
	let done: Promise<void> | undefined;
	w.on.get("message")!({ data: "check-navigation", source: w.registration.active,
		ports: [{ postMessage: (value: unknown) => replies.push(value), close() {} }],
		waitUntil: (p: Promise<void>) => { done = p; } });
	try {
		await started.promise;
		assert.deepEqual([...replies], [true], "the old fetch can finish while activation waits");
	} finally {
		finish.resolve();
		await done;
	}
	assert.deepEqual(replies, [true]);
});

test("a takeover serves the new checked document on the original navigation", async () => {
	const store = new MemCaches(), target = await worker({}, BUILD, store);
	await target.life("install");
	const before = await worker({}, OLD, store);
	await before.life("install");
	before.registration.waiting = { postMessage(data, [port]) {
		port!.postMessage(data === "shell-build" ? BUILD : data === "check-navigation");
		port!.close();
	} };
	const reply = await before.ask("index.html?m=4", "document");
	assert.equal(reply.status, 200);
	assert.equal(reply.headers.get("cross-origin-embedder-policy"), "require-corp");
	assert.ok((await reply.text()).includes(`src="p/${BUILD}/app.js"`));
});

test("a silent FAQ keeps the shells it could have opened and releases later builds", async () => {
	const store = new MemCaches(), builds = [OLD, ...Array.from({ length: 9 }, (_, i) => (i + 1).toString(16).padStart(12, "0"))];
	const faq = { id: "faq", url: new URL("faq/", ORIGIN).href, postMessage(_: string, [port]: MessagePort[]) {
		port!.postMessage(null);
		port!.close();
	} };
	const wizard = { id: "wizard", url: ORIGIN, postMessage(_: string, [port]: MessagePort[]) {
		port!.postMessage(OLD);
		port!.close();
	} };
	for (const build of builds) {
		const w = await worker({}, build, store);
		w.windows.push(faq, wizard);
		await w.life("install");
		await w.life("activate");
		if (build === builds.at(-1)) {
			const names = await w.caches.keys();
			assert.ok(!names.some((name) => name.endsWith(builds[5]!)), "deployment six happened after the FAQ opened");
			assert.ok(names.some((name) => name.endsWith(OLD)));
			w.site.asked.length = 0;
			assert.equal(await (await w.ask(`p/${OLD}/probe-worker.js`)).text(), "export {};");
			assert.deepEqual(w.site.asked, []);
		}
	}
});

test("automatic activation keeps the next offline document, descriptor and worker together", async () => {
	for (const [missing, stamped] of [[null, true], ["./", true], [`p/${BUILD}/probe-worker.js`, true], ["./", false]] as const) {
		let offline = false;
		const store = new MemCaches(), options = { offline: () => offline };
		const a = await worker(options, OLD, store);
		await a.life("install");
		await a.life("activate");
		const previous = await a.caches.open(await a.current());
		if (!stamped) assert.equal(await previous.delete(new Request(new URL("installed-at", ORIGIN))), true);
		const b = await worker(options, BUILD, store);
		await b.life("install");
		const cache = await b.caches.open(await b.current());
		if (missing) assert.equal(await cache.delete(new Request(new URL(missing, ORIGIN))), true);
		offline = true;
		await b.life("activate");
		const expected = missing ? OLD : BUILD;
		const doc = await b.ask("?m=saved", "document");
		assert.equal(doc.status, 200);
		assert.ok((await doc.text()).includes(`src="p/${expected}/app.js"`), String(missing));
		assert.equal((await (await b.ask("site.json")).json()).build, expected);
		assert.equal(await (await b.ask(`p/${expected}/probe-worker.js`)).text(), "export {};");
	}
});

test("offline readiness checks the build waiting to take the next visit", async () => {
	const store = new MemCaches(), a = await worker({}, OLD, store);
	await a.life("install");
	await a.life("activate");
	const b = await worker({}, BUILD, store);
	await b.life("install");
	const peer = (build: string) => ({ postMessage(_: string, [port]: MessagePort[]) {
		port!.postMessage(build);
		port!.close();
	} });
	const reg = { active: peer(OLD), waiting: peer(BUILD), scope: ORIGIN };
	Object.defineProperty(globalThis, "navigator", { configurable: true, value: { serviceWorker: { getRegistration: async () => reg } } });
	Object.assign(b.caches, { has: async (name: string) => store.all.has(name) });
	assert.equal(await shellKept(OLD, new URL(ORIGIN)), true);
	const next = await b.caches.open(await b.current());
	assert.equal(await next.delete(new Request(ORIGIN)), true);
	assert.equal(await shellKept(OLD, new URL(ORIGIN)), false);
});

test("a runtime cache miss verifies the worker supplied by the host", async (t) => {
	const w = await worker(), expected = "/* original worker */";
	const digest = await digestOf(new TextEncoder().encode(expected)), path = `c/${digest}/vm-worker.js`;
	let body = expected;
	t.mock.method(globalThis, "fetch", async () => new Response(body, { headers: { "content-type": "text/javascript" } }));
	assert.equal(await (await w.ask(path, "worker")).text(), expected);
	body = "/* different build */";
	const reply = await w.ask(path, "worker").catch(() => undefined);
	assert.ok(!reply?.ok || await reply.text() === expected);
});

test("a verified old script still loads when its cache cannot be opened for writing", async (t) => {
	const store = new MemCaches(), a = await worker({}, OLD, store);
	await a.life("install");
	await a.life("activate");
	const path = `p/${OLD}/probe-worker.js`, old = await a.caches.open(await a.current());
	assert.equal(await old.delete(new Request(new URL(path, ORIGIN))), true);
	const b = await worker({}, BUILD, store);
	await b.life("install");
	await b.life("activate");
	t.mock.method(b.caches, "open", async () => { throw new Error("cannot open cache"); });
	let body = "/* different build */";
	t.mock.method(globalThis, "fetch", async () => new Response(body, { headers: { "content-type": "text/javascript" } }));
	assert.ok(!(await b.ask(path, "worker").catch(() => undefined))?.ok);
	body = "export {};";
	const writes: Promise<unknown>[] = [];
	assert.equal(await (await b.ask(path, "worker", writes)).text(), body);
	await Promise.all(writes);
});

test("a cold worker recovers a document route that could not be saved", async () => {
	const store = new MemCaches(), a = await worker({}, OLD, store);
	await a.life("install");
	await a.life("activate");
	const b = await worker({}, BUILD, store);
	await b.life("install");
	const cache = await b.caches.open(await b.current());
	await cache.delete(new Request(ORIGIN));
	await b.life("activate");
	const cold = await worker({ offline: () => true }, BUILD, store);
	let reported: string | null = null;
	Object.assign((globalThis as unknown as { clients: object }).clients, { get: async () => ({
		postMessage(_: string, [port]: MessagePort[]) { port!.postMessage(reported); port!.close(); },
	}) });
	for (const expected of [OLD, BUILD]) {
		reported = expected === OLD ? null : BUILD;
		const reply = await new Promise<Response>((resolve) => cold.on.get("fetch")!({
			request: new Request(new URL("site.json", ORIGIN)), clientId: expected, respondWith: resolve, waitUntil() {},
		}));
		assert.equal((await reply.json()).build, expected);
	}
});
