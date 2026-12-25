// SPDX-License-Identifier: 0BSD
// The service worker in Node, with stand-ins for the cache and the network.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./sw-navigation.ts";
import { withEarly } from "../../early.ts";
import { shellKept } from "../../src/update.ts";
import { partDigest } from "../../src/content.ts";
import { digestOf } from "../../src/release.ts";
import { MemCaches, release } from "./fakes.ts";

import { BUILD, OLD, ORIGIN, RELEASE, WORKER, worker } from "./sw-world.ts";

test("versioned requests find the retained builds and activation prunes the oldest", async () => {
	const w = await worker(), path = `p/${OLD}/files-worker.js`;
	await w.life("install");
	const name = await w.current(), prefix = name.slice(0, -BUILD.length);
	for (const [n, at] of [["111111111111", 1], ["222222222222", 2], [OLD, 3]] as const) {
		const c = await w.caches.open(prefix + n);
		await c.put(new URL(`p/${n}/files-worker.js`, ORIGIN).href, new Response("export {};"));
		await c.put(new URL("installed-at", ORIGIN).href, new Response(String(at)));
	}
	await w.life("activate");
	assert.equal(await (await w.ask(path)).text(), "export {};");
	assert.equal(await (await w.ask("p/222222222222/files-worker.js")).text(), "export {};");
	assert.equal((await w.ask("p/111111111111/files-worker.js")).status, 404);
	assert.deepEqual((await w.caches.keys()).sort(), [prefix + "222222222222", prefix + OLD, name].sort());
});

test("a rollback keeps the build among the two most recently used shells", async (t) => {
	let time = 0;
	t.mock.method(Date, "now", () => time);
	const [first, second, third, next] = [BUILD, OLD, "cccccccccccc", "dddddddddddd"] as const;
	for (const tick of [1, 0, -1]) {
		const store = new MemCaches();
		time = 100;
		for (const id of [first, second, third, first, next]) {
			const w = await worker({}, id, store);
			time += tick;
			await w.life("install");
			await w.life("activate");
			if (id === next) {
				w.site.asked = [];
				for (const kept of [first, third]) {
					assert.equal(await (await w.ask(`p/${kept}/probe-worker.js`)).text(), "export {};");
				}
				assert.deepEqual(w.site.asked, [], "both earlier builds are on disk");
				assert.equal((await w.ask(`p/${second}/probe-worker.js`)).status, 404);
			}
		}
	}
});

test("a site in the middle of a deployment is not installed", async () => {
	await assert.rejects((await worker({ build: "cccccccccccc" })).life("install"), /another build/);
	await assert.rejects((await worker({ page: "cccccccccccc" })).life("install"), /another build/);
	await assert.rejects((await worker({ html: true })).life("install"), /text\/html/);
	await assert.rejects((await worker({ script: "export { };" })).life("install"), /wrong bytes/);
	await assert.rejects((await worker({ icon: true })).life("install"), /text\/html/);
	await (await worker()).life("install");
});

test("shell install uses the script media type that the browser checks", async () => {
	for (const scriptType of ["text/plain; name=javascript", "application/not-javascript"]) {
		const w = await worker({ scriptType });
		await assert.rejects(w.life("install"));
	}
	for (const scriptType of ["TEXT/JAVASCRIPT; charset=UTF-8", "application/ecmascript"]) {
		const w = await worker({ scriptType });
		await w.life("install");
		assert.equal(await (await w.ask(WORKER)).text(), "export {};");
	}
});

test("the settings of the owner of the site are the newest ones, and the kept ones without internet", async () => {
	let offline = false;
	const w = await worker({ offline: () => offline }), relay = async () => (await (await w.ask("config.json")).json() as { relayFile?: string }).relayFile;
	await w.life("install");
	w.site.config = '{"relayFile":"relay.json"}';
	assert.equal(await relay(), "relay.json");
	// Half of a file does not take the place of the good one.
	w.site.config = '{"relayFile":';
	assert.equal(await relay(), "relay.json");
	offline = true;
	assert.equal(await relay(), "relay.json");
	w.site.asked = [];
	assert.equal((await w.ask(WORKER)).status, 200);
	assert.deepEqual(w.site.asked, [], "all else comes from the kept copy");
});

test("a healthy settings request needs no cache lookup", async (t) => {
	const w = await worker(), match = t.mock.method(w.caches, "match");
	await w.life("install");
	w.site.config = '{"revision":2}';
	const writes: Promise<unknown>[] = [];
	assert.deepEqual(await (await w.ask("config.json", "", writes)).json(), { revision: 2 });
	await Promise.all(writes);
	assert.equal(match.mock.callCount(), 0);
});

test("settings can arrive while the fallback lookup is still pending", async (t) => {
	const w = await worker(), fetch = globalThis.fetch;
	await w.life("install");
	const network = Promise.withResolvers<void>(), lookup = Promise.withResolvers<void>();
	const reading = Promise.withResolvers<void>();
	t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
		await network.promise;
		return fetch(...args);
	});
	t.mock.method(w.caches, "match", async () => {
		reading.resolve();
		await lookup.promise;
		return new Response("{}");
	});
	t.mock.timers.enable({ apis: ["setTimeout"] });
	w.site.config = '{"revision":2}';
	const writes: Promise<unknown>[] = [], reply = w.ask("config.json", "", writes);
	t.mock.timers.tick(1000);
	await reading.promise;
	network.resolve();
	try { assert.deepEqual(await (await reply).json(), { revision: 2 }); }
	finally { lookup.resolve(); await Promise.all(writes); }
});

test("a slow cache write cannot hide the new site settings", async () => {
	const w = await worker();
	await w.life("install");
	const c = await w.caches.open(await w.current()), put = c.put.bind(c);
	const gate = Promise.withResolvers<void>(), pending: Promise<unknown>[] = [];
	c.put = async (key, response) => {
		await gate.promise;
		await put(key, response);
	};
	w.caches.open = async () => c;
	w.site.config = '{"relayFile":"new.json"}';
	try {
		const response = await w.ask("config.json", "", pending);
		assert.deepEqual(await response.json(), { relayFile: "new.json" });
		assert.equal(pending.length, 1);
	} finally {
		gate.resolve();
		await Promise.all(pending);
	}
	assert.deepEqual(await (await c.match(new URL("config.json", ORIGIN).href))!.json(), { relayFile: "new.json" });
});

for (const delay of ["network", "write"]) {
	test(`a slow ${delay} cannot replace a later checked copy offline`, async (t) => {
		let offline = false;
		const w = await worker({ offline: () => offline });
		await w.life("install");
		const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
		const writes: Promise<unknown>[] = [];
		let first = true;
		const pause = async () => {
			if (!first) return;
			first = false;
			entered.resolve();
			await release.promise;
		};
		if (delay === "network") {
			const fetch = globalThis.fetch;
			t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
				const response = await fetch(...args);
				await pause();
				return response;
			});
		} else {
			const cache = await w.caches.open(await w.current()), put = cache.put.bind(cache);
			cache.put = async (key, response) => {
				await pause();
				return put(key, response);
			};
			w.caches.open = async () => cache;
		}
		w.site.config = '{"revision":1}';
		const older = w.ask("config.json", "", writes);
		try {
			await entered.promise;
			w.site.config = '{"revision":2}';
			assert.deepEqual(await (await w.ask("config.json", "", writes)).json(), { revision: 2 });
		} finally {
			release.resolve();
			await older;
			await Promise.all(writes);
			t.mock.restoreAll();
		}
		offline = true;
		assert.deepEqual(await (await w.ask("config.json")).json(), { revision: 2 }, delay);
	});
}

test("a delayed settings request uses the newer checked reply from another tab", async (t) => {
	const w = await worker();
	await w.life("install");
	const fetch = globalThis.fetch;
	for (const first of ['{"revision":1}', 'damaged']) {
		const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
		w.site.config = first;
		t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
			const response = await fetch(...args);
			entered.resolve();
			await release.promise;
			return response;
		});
		const older = w.ask("config.json");
		try {
			await entered.promise;
			t.mock.restoreAll();
			w.site.config = JSON.stringify({ newestAfter: first });
			const writes: Promise<unknown>[] = [];
			assert.deepEqual(await (await w.ask("config.json", "", writes)).json(), { newestAfter: first });
			await Promise.all(writes);
		} finally {
			release.resolve();
		}
		assert.deepEqual(await (await older).json(), { newestAfter: first });
	}
});

test("a failed settings write still saves the latest checked response in the queue", async () => {
	const w = await worker();
	await w.life("install");
	const cache = await w.caches.open(await w.current()), put = cache.put.bind(cache);
	const release = Promise.withResolvers<void>(), started = Promise.withResolvers<void>();
	const stored: number[] = [], writes: Promise<unknown>[] = [];
	cache.put = async (key, response) => {
		const { revision } = await response.clone().json();
		stored.push(revision);
		if (revision === 1) {
			started.resolve();
			await release.promise;
			throw new Error("storage full");
		}
		await put(key, response);
	};
	w.caches.open = async () => cache;
	try {
		for (const revision of [1, 2, 3]) {
			w.site.config = JSON.stringify({ revision });
			const r = await w.ask("config.json", "", writes);
			assert.deepEqual(await r.json(), { revision });
			if (revision === 1) {
				await started.promise;
				w.site.config = "damaged";
				assert.deepEqual(await (await w.ask("config.json")).json(), { revision });
			}
		}
		w.site.config = "damaged";
		const fallback = await w.ask("config.json", "", writes);
		assert.deepEqual(await fallback.json(), { revision: 3 });
	} finally {
		release.resolve();
		await Promise.all(writes);
	}
	assert.deepEqual(stored, [1, 3]);
	assert.deepEqual(await (await cache.match(new URL("config.json", ORIGIN).href))!.json(), { revision: 3 });
});

test("an unusable release list leaves the last published list available offline", async () => {
	let offline = false;
	const w = await worker({ offline: () => offline }), good = JSON.parse(w.site.releases);
	await w.life("install");
	for (const value of [{}, { ...good, releases: "unavailable" }, { ...good, format: 2 }, { ...good, images: { [RELEASE]: RELEASE } }]) {
		w.site.releases = JSON.stringify(value);
		assert.deepEqual(await (await w.ask("releases.json")).json(), good);
	}
	offline = true;
	assert.deepEqual(await (await w.ask("releases.json")).json(), good);
});

test("reading a cached shell file needs one cache operation", async (t) => {
	const w = await worker();
	await w.life("install");
	const open = t.mock.method(w.caches, "open"), match = t.mock.method(w.caches, "match");
	w.site.asked = [];
	assert.equal(await (await w.ask(WORKER)).text(), "export {};");
	assert.equal(match.mock.callCount(), 1);
	assert.equal(open.mock.callCount(), 0);
	assert.deepEqual(w.site.asked, []);
});

test("a failed cache read can still serve the verified shell from the site", async () => {
	const w = await worker();
	await w.life("install");
	w.caches.match = async () => { throw new Error("cache read failed"); };
	w.caches.open = async () => { throw new Error("cache unavailable"); };
	w.site.asked = [];
	const reply = await w.ask(WORKER);
	assert.equal(await reply.text(), "export {};");
	assert.equal(reply.headers.get("cross-origin-embedder-policy"), "require-corp");
	assert.deepEqual(w.site.asked, [WORKER]);
});

test("a failed install releases its partial cache and preserves the previous build", async () => {
	const w = await worker({ script: "wrong" }), name = `bunix-site:${encodeURIComponent(ORIGIN)}:${OLD}`, old = await w.caches.open(name);
	await old.put(new URL("./", ORIGIN).href, new Response("good"));
	await assert.rejects(w.life("install"), /wrong bytes/);
	assert.deepEqual(await w.caches.keys(), [name]);
	assert.equal(await (await old.match(ORIGIN))!.text(), "good");
});

test("a repair that fails after the install stamp went missing keeps the readable files", async () => {
	let offline = false;
	const w = await worker({ offline: () => offline });
	await w.life("install");
	await w.life("activate");
	const name = await w.current(), c = await w.caches.open(name);
	for (const entry of ["installed-at", "icon.svg"]) await c.delete({ url: new URL(entry, ORIGIN).href } as Request);
	offline = true;
	await assert.rejects(w.life("install"));
	assert.ok((await w.caches.keys()).includes(name));
	assert.equal(await (await w.ask(WORKER)).text(), "export {};");
	offline = false;
	await w.life("install");
	offline = true;
	assert.equal(await (await w.ask("icon.svg")).text(), "<svg/>");
});

test("reinstalling a complete build during an outage preserves its offline shell", async () => {
	let offline = false;
	const w = await worker({ offline: () => offline });
	await w.life("install");
	offline = true;
	w.site.asked = [];
	await w.life("install");
	assert.deepEqual(w.site.asked, []);
	assert.equal(await (await w.ask(WORKER)).text(), "export {};");
});

test("the manifest must name this build and its release in their own fields", async () => {
	const w = await worker();
	w.site.manifest = JSON.stringify({ format: 1, build: OLD, release: RELEASE, shell: [WORKER] });
	await assert.rejects(w.life("install"), /another build/);
	w.site.manifest = JSON.stringify({ format: 1, build: BUILD, release: RELEASE, shell: [WORKER] });
	await assert.rejects(w.life("install"));
});

test("a build number elsewhere on the page cannot vouch for the entry script", async () => {
	const w = await worker();
	w.site.page = `<!doctype html><!-- ${BUILD} --><script src="p/${OLD}/app.js"></script>`;
	await assert.rejects(w.life("install"), /another build/);
});

test("the real page is a page of its build, and a script of another build is found wherever it stands", async () => {
	const real = readFileSync(new URL("../../page/index.html", import.meta.url), "utf8"), w = await worker();
	w.site.page = real.replaceAll("%BASE%", `p/${BUILD}/`);
	await w.life("install");
	assert.ok((await w.caches.keys()).length, "it is kept");
	const other = await worker();
	other.site.page = real.replace("%BASE%app.js", `p/${OLD}/app.js`).replaceAll("%BASE%", `p/${BUILD}/`);
	await assert.rejects(other.life("install"), /another build/);
	other.site.page = real.replace("%BASE%keys-early.js", `p/${OLD}/keys-early.js`).replaceAll("%BASE%", `p/${BUILD}/`);
	await assert.rejects(other.life("install"), /another build/);
	// As pack.ts writes it: the first script is a part of the page.
	const packed = await worker();
	packed.site.page = withEarly(real, "self.a = 1").replaceAll("%BASE%", `p/${BUILD}/`);
	await packed.life("install");
	assert.ok((await packed.caches.keys()).length);
});

test("a damaged release cannot become the only offline copy", async () => {
	const w = await worker();
	w.site.release = '{"damaged":true}';
	await assert.rejects(w.life("install"), /wrong bytes/);
});

test("a bad settings file cannot become the first or last offline copy", async () => {
	const w = await worker();
	w.site.config = "{";
	await assert.rejects(w.life("install"));
	w.site.config = '{"relay":"local"}';
	await w.life("install");
	w.site.config = "[]";
	assert.deepEqual(await (await w.ask("config.json")).json(), { relay: "local" });
});

test("a late desktop import uses the kept module even when its name has no .js suffix", async () => {
	const w = await worker({ offline: () => true }), c = await w.caches.open("bunix-parts");
	await c.put(new URL(`c/${RELEASE}/desktop.json`, ORIGIN).href, new Response('{"module":"desktop","memoryMiB":384}'));
	for (const file of ["desktop.mjs", "desktop"]) {
		if (file === "desktop") assert.equal(await c.delete(new Request(new URL(`c/${RELEASE}/desktop.json`, ORIGIN))), true);
		const path = `c/${RELEASE}/${file}`;
		await c.put(new URL(path, ORIGIN).href, new Response("export const screen = 1;", { headers: {
			"content-type": "application/octet-stream", "cross-origin-embedder-policy": "require-corp",
		} }));
		const r = await w.ask(path, "script");
		assert.equal(await r.text(), "export const screen = 1;");
		assert.match(r.headers.get("content-type") ?? "", /javascript/);
		assert.equal(r.headers.get("cross-origin-embedder-policy"), "require-corp");
	}
	assert.deepEqual(w.site.asked, []);
});

test("a runtime worker can load from its versioned site URL when its cache cannot be read", async (t) => {
	const digest = await digestOf(new TextEncoder().encode("export {};"));
	const w = await worker(), path = `c/${digest}/vm-worker.js`;
	w.caches.open = w.caches.match = async () => { throw new Error("cache read failed"); };
	let requests = 0;
	t.mock.method(globalThis, "fetch", async (input: Request) => {
		assert.equal(input.url, new URL(path, ORIGIN).href);
		requests++;
		return new Response("export {};", { headers: { "content-type": "text/javascript" } });
	});
	const r = await w.ask(path, "worker");
	assert.equal(await r.text(), "export {};");
	assert.equal(r.headers.get("cross-origin-embedder-policy"), "require-corp");
	assert.equal(requests, 1);
});

test("the shell never serves an unchecked script after a cache miss", async (t) => {
	const w = await worker(), key = new URL(WORKER, ORIGIN).href;
	await w.life("install");
	const c = await w.caches.open(await w.current());
	await c.delete({ url: key } as Request);
	t.mock.method(globalThis, "fetch", async () => new Response("different build", { headers: { "content-type": "text/javascript" } }));
	assert.ok(!(await w.ask(WORKER).catch(() => null))?.ok);
});

test("activation leaves shell caches of other registrations on this origin alone", async () => {
	const w = await worker();
	const other = ["111111111111", "222222222222", OLD].map((id) => `bunix-site:${encodeURIComponent(ORIGIN + "archive/")}:${id}`);
	const prefix = `bunix-site:${encodeURIComponent(ORIGIN)}:`;
	other.push("bunix-shell-preview-assets", ...["preview", "notes", "settings"].map((name) => prefix + name));
	for (const name of other) {
		const c = await w.caches.open(name);
		await c.put(new URL("archive/installed-at", ORIGIN).href, new Response("123"));
	}
	await w.life("install");
	await w.life("activate");
	for (const name of other) {
		assert.equal(await (await (await w.caches.open(name)).match(new URL("archive/installed-at", ORIGIN).href))?.text(), "123");
	}
});

test("two incomplete recent shells cannot displace the last complete fallback", async () => {
	const store = new MemCaches();
	for (const id of [OLD, "111111111111", "222222222222", BUILD]) {
		const w = await worker({}, id, store);
		await w.life("install");
		await w.life("activate");
		if (id !== OLD) assert.equal(await (await w.caches.open(await w.current())).delete(new Request(ORIGIN)), true);
	}
	const cold = await worker({ offline: () => true }, BUILD, store);
	assert.ok((await (await cold.ask("?m=saved", "document")).text()).includes(`p/${OLD}/app.js`));
	assert.equal((await (await cold.ask("site.json")).json()).build, OLD);
});

test("the page is kept only when its files are in the cache of its service worker", async () => {
	const w = await worker(), page = new URL(ORIGIN), kept = () => shellKept(BUILD, page);
	Object.assign(w.caches, { has: async (n: string) => (await w.caches.keys()).includes(n) });
	const responder = { postMessage(data: string, ports: MessagePort[]) { w.on.get("message")!({ data, ports }); } };
	let active: object | null = responder;
	Object.defineProperty(globalThis, "navigator", { configurable: true, value: { serviceWorker: { getRegistration: async () => ({ active, scope: page.href }) } } });
	assert.equal(await kept(), false);
	assert.deepEqual(await w.caches.keys(), [], "the question makes no cache");
	await w.life("install");
	await w.life("activate");
	assert.equal(await kept(), true);
	assert.equal(await shellKept(OLD, page), false);
	const cache = await w.caches.open(await w.current());
	assert.equal(await cache.delete(new Request(new URL("installed-at", page))), true);
	assert.equal(await kept(), true, "the active worker can reopen its complete shell without the cleanup timestamp");
	const script = new URL(WORKER, page).href;
	const copy = await cache.match(script);
	await cache.delete(new Request(script));
	assert.equal(await kept(), false, "an install stamp cannot stand in for a missing script");
	await cache.put(script, copy!);
	assert.equal(await kept(), true);
	active = null;
	assert.equal(await kept(), false);
	active = responder;
	await (await w.caches.open(await w.current())).delete({ url: page.href } as Request);
	assert.equal(await kept(), false, "the worker is active, but the page is gone");
});

test("a desktop cache miss verifies all files before serving the requested module", async (t) => {
	const w = await worker(), encoder = new TextEncoder();
	const files: [string, ArrayBuffer][] = [["desktop.json", "{}"], ["display", "export default 7;"]].map(
		([name, body]) => [name!, encoder.encode(body).buffer]);
	const digest = await partDigest(files), saved = await release();
	saved.release.parts[digest] = { role: "desktop", need: "demand", files: files.map(([name]) => name),
		bytes: files.reduce((sum, [, bytes]) => sum + bytes.byteLength, 0) };
	const descriptor = JSON.stringify(saved.release), id = await digestOf(encoder.encode(descriptor));
	const parts = await w.caches.open("bunix-parts");
	await parts.put(new URL(`c/${id}/release.json`, ORIGIN).href, new Response(descriptor));
	const path = `c/${digest}/display`;
	let damaged = true;
	t.mock.method(globalThis, "fetch", async (input: string | Request | URL) => {
		const href = input instanceof Request ? input.url : String(input);
		const file = files.find(([name]) => href === new URL(`c/${digest}/${name}`, ORIGIN).href);
		return file ? new Response(damaged && file[0] === "desktop.json" ? "[]" : file[1], { headers: { "content-type": "application/octet-stream" } }) : new Response(null, { status: 404 });
	});
	assert.ok(!(await w.ask(path, "script").catch(() => undefined))?.ok, "a changed sibling invalidates the part");
	damaged = false;
	const r = await w.ask(path, "script");
	assert.equal(await r.text(), "export default 7;");
	assert.match(r.headers.get("content-type") ?? "", /javascript/);
});
