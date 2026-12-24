// SPDX-License-Identifier: 0BSD
// The service worker in Node, with stand-ins for the cache and the network.
import assert from "node:assert/strict";
import { test } from "node:test";
import { digestOf } from "../../src/release.ts";
import { shellKept } from "../../src/update.ts";
import { MemCaches } from "./fakes.ts";

const ORIGIN = "https://site.example/", BUILD = "bbbbbbbbbbbb", OLD = "aaaaaaaaaaaa", WORKER = `p/${BUILD}/probe-worker.js`;
let serial = 0;

const pageOf = (build = BUILD) => `<!doctype html><script src="p/${build}/app.js"></script>`;

/** A service worker of its own, with its events. `injected`: the browser has a copy of the page into which the host put a script. */
async function worker(o: { script?: string; build?: string; page?: string; html?: boolean; icon?: boolean; offline?: () => boolean; injected?: boolean } = {}) {
	const on = new Map<string, (e: object) => void>(), store = new MemCaches(), caches = { open: (n: string) => store.open(n), keys: async () => [...store.all.keys()], delete: async (n: string) => store.all.delete(n) };
	const site = { config: "{}", asked: [] as string[] };
	const reply = (text: string, type: string) => new Response(text, { headers: { "content-type": type } });
	Object.assign(globalThis, {
		SHELL: ["./", "site.json", "config.json", "icon.svg", WORKER], HASHES: { ...(o.injected ? { "./": await digestOf(new TextEncoder().encode(pageOf())) } : {}), [WORKER]: await digestOf(new TextEncoder().encode("export {};")) }, BUILD, caches, registration: { scope: ORIGIN }, clients: { claim: async () => {} }, addEventListener: (n: string, f: (e: object) => void) => on.set(n, f),
		fetch: async (u: string | Request, init?: RequestInit) => {
			const path = new URL(typeof u === "string" ? u : u.url).pathname.slice(1);
			site.asked.push(path);
			if (o.offline?.()) throw new TypeError("Failed to fetch");
			if (!path) return reply(pageOf(o.page) + (o.injected && init?.cache !== "reload" ? "<script>of the host</script>" : ""), "text/html");
			if (path === "icon.svg") return reply("<svg/>", o.icon ? "text/html" : "image/svg+xml");
			if (path === "site.json") return reply(JSON.stringify({ build: o.build ?? BUILD }), "application/json");
			if (path === "config.json") return reply(site.config, "application/json");
			if (path === WORKER) return o.html ? reply("<!doctype html>", "text/html") : reply(o.script ?? "export {};", "text/javascript");
			return new Response(null, { status: 404 });
		},
	});
	await import(`../../src/sw.ts?n=${++serial}`);
	const life = (name: string) => {
		let done: Promise<void> = Promise.resolve();
		on.get(name)!({ waitUntil: (p: Promise<void>) => (done = p) });
		return done;
	};
	const ask = async (path: string): Promise<Response> => {
		let r: Promise<Response> | null = null;
		const request = new Request(new URL(path, ORIGIN));
		on.get("fetch")!({ request, respondWith: (p: Promise<Response>) => (r = p) });
		return await (r ?? fetch(request));
	};
	return { life, ask, site, caches };
}

test("a tab with the old page still gets its workers after the take-over, and older pages go", async () => {
	const w = await worker(), path = `p/${OLD}/files-worker.js`;
	for (const [n, at] of [["111111111111", 1], ["222222222222", 2], [OLD, 3]] as const) {
		const c = await w.caches.open(`bunix-shell-${n}`);
		await c.put(new URL(`p/${n}/files-worker.js`, ORIGIN).href, new Response("export {};"));
		await c.put(new URL("installed-at", ORIGIN).href, new Response(String(at)));
	}
	// A page of the first public versions is open too.
	const first = `p/333333333333/files-worker.js`;
	await (await w.caches.open("bunix-page-333333333333")).put(new URL(first, ORIGIN).href, new Response("export {};"));
	await w.life("install");
	await w.life("activate");
	assert.equal((await w.ask(path)).status, 200);
	assert.equal((await w.ask(first)).status, 200);
	await w.caches.delete("bunix-page-333333333333");
	assert.deepEqual((await w.caches.keys()).sort(), ["bunix-shell-222222222222", `bunix-shell-${OLD}`, `bunix-shell-${BUILD}`].sort());
});

test("a site in the middle of a deployment is not installed", async () => {
	await assert.rejects((await worker({ build: "cccccccccccc" })).life("install"), /another build/);
	await assert.rejects((await worker({ page: "cccccccccccc" })).life("install"), /another build/);
	await assert.rejects((await worker({ html: true })).life("install"), /text\/html/);
	await assert.rejects((await worker({ script: "export { };" })).life("install"), /wrong bytes/);
	await assert.rejects((await worker({ icon: true })).life("install"), /text\/html/);
	await (await worker()).life("install");
});

test("the kept page is the one of the build, also when the host put a script into the copy of the browser", async () => {
	const w = await worker({ injected: true });
	await w.life("install");
	assert.equal(await (await w.ask("")).text(), pageOf());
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

test("the page is kept only when its files are in the cache of its service worker", async () => {
	const w = await worker(), page = new URL(ORIGIN), shell = (globalThis as unknown as { SHELL: string[] }).SHELL, kept = () => shellKept({ format: 1, build: BUILD, shell, release: "" }, page);
	Object.assign(w.caches, { has: async (n: string) => (await w.caches.keys()).includes(n) });
	let active: object | null = {};
	Object.defineProperty(globalThis, "navigator", { configurable: true, value: { serviceWorker: { getRegistration: async () => ({ active }) } } });
	assert.equal(await kept(), false);
	assert.deepEqual(await w.caches.keys(), [], "the question makes no cache");
	await w.life("install");
	assert.equal(await kept(), true);
	assert.equal(await shellKept({ format: 1, build: OLD, shell, release: "" }, page), false);
	active = null;
	assert.equal(await kept(), false);
	active = {};
	const c = await w.caches.open(`bunix-shell-${BUILD}`);
	for (const f of [WORKER, "./"]) {
		const url = new URL(f, page).href, r = (await c.match(url))!.clone();
		await c.delete({ url } as Request);
		assert.equal(await kept(), false, `the worker is active, but ${f} is gone`);
		await c.put(url, r);
		assert.equal(await kept(), true);
	}
});
