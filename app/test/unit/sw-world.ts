// SPDX-License-Identifier: 0BSD
// The service worker in Node, with stand-ins for the cache and the network.
import assert from "node:assert/strict";
import { digestOf } from "../../src/release.ts";
import { MemCaches } from "./fakes.ts";

export const ORIGIN = "https://site.example/", BUILD = "bbbbbbbbbbbb", OLD = "aaaaaaaaaaaa", WORKER = `p/${BUILD}/probe-worker.js`;
export const RELEASE = "a".repeat(64);
let serial = 0;

export const pageOf = (build = BUILD): string => `<!doctype html><script src="p/${build}/app.js"></script>`;

/** A service worker of its own, with its events. `injected`: the browser has a copy of the page into which the host put a script. */
export async function worker(o: { script?: string; scriptType?: string; build?: string; page?: string; html?: boolean; icon?: boolean; offline?: () => boolean; injected?: boolean } = {}, id = BUILD, store = new MemCaches()) {
	const on = new Map<string, (e: object) => void>(), caches = {
		open: (n: string) => store.open(n),
		match: async (u: string, o: { cacheName: string }) => store.all.get(o.cacheName)?.get(u)?.clone(),
		keys: async () => [...store.all.keys()],
		delete: async (n: string) => store.all.delete(n),
	};
	const windows: { url: string; postMessage(kind: string, ports: MessagePort[]): void }[] = [];
	const registration = { scope: ORIGIN, active: {}, waiting: null as { postMessage(data: string, ports: MessagePort[]): void } | null };
	const workerPath = `p/${id}/probe-worker.js`;
	const site = { config: "{}", releases: "", asked: [] as string[], manifest: "", page: "", release: "{}", claims: 0, skips: 0 };
	const reply = (text: string, type: string) => new Response(text, { headers: { "content-type": type } });
	const releasePath = `c/${await digestOf(new TextEncoder().encode(site.release))}/release.json`;
	const digest = releasePath.split("/")[1]!;
	site.releases = JSON.stringify({ format: 1, releases: [digest], builds: [id], images: { [RELEASE]: digest, [`${RELEASE}/${"c".repeat(64)}`]: digest } });
	const shell = ["./", "site.json", "config.json", "releases.json", "icon.svg", workerPath, releasePath];
	Object.assign(globalThis, {
		SHELL: { ...Object.fromEntries(shell.map((path) => [path, null])), [workerPath]: await digestOf(new TextEncoder().encode("export {};")), ...(o.injected ? { "./": await digestOf(new TextEncoder().encode(pageOf(id))) } : {}) },
		BUILD: id, caches, registration,
		clients: { matchAll: async () => windows, claim: async () => { site.claims++; } }, skipWaiting: async () => { site.skips++; },
		addEventListener: (n: string, f: (e: object) => void) => on.set(n, f),
		fetch: async (u: string | Request, init?: RequestInit) => {
			const path = new URL(typeof u === "string" ? u : u.url).pathname.slice(1);
			site.asked.push(path);
			if (o.offline?.()) throw new TypeError("Failed to fetch");
			if (!path) return reply((site.page || pageOf(o.page ?? id)) + (o.injected && init?.cache !== "reload" ? "<script>of the host</script>" : ""), "text/html");
			if (path === "icon.svg") return reply("<svg/>", o.icon ? "text/html" : "image/svg+xml");
			if (path === "site.json") return reply(site.manifest || JSON.stringify({ format: 1, build: o.build ?? id, shell, release: releasePath.split("/")[1] }), "application/json");
			if (path === "config.json") return reply(site.config, "application/json");
			if (path === "releases.json") return reply(site.releases, "application/json");
			if (path === releasePath) return reply(site.release, "application/json");
			if (path === workerPath) return o.html ? reply("<!doctype html>", "text/html") : reply(o.script ?? "export {};", o.scriptType ?? "text/javascript");
			return new Response(null, { status: 404 });
		},
	});
	await import(`../../src/sw.ts?n=${++serial}`);
	const life = (name: string) => {
		let done: Promise<void> = Promise.resolve();
		on.get(name)!({ waitUntil: (p: Promise<void>) => (done = p) });
		return done;
	};
	const ask = async (path: string, destination: RequestDestination = "", pending: Promise<unknown>[] = []): Promise<Response> => {
		let r: Promise<Response> | null = null;
		const request = new Request(new URL(path, ORIGIN));
		if (destination === "document") Object.defineProperty(request, "mode", { value: "navigate" });
		Object.defineProperty(request, "destination", { value: destination });
		on.get("fetch")!({ request, waitUntil: (p: Promise<unknown>) => pending.push(p), respondWith: (p: Promise<Response>) => (r = p) });
		return await (r ?? fetch(request));
	};
	const current = async () => {
		const names = (await caches.keys()).filter((k) => k.endsWith(id));
		assert.equal(names.length, 1);
		return names[0]!;
	};
	return { registration, windows, life, ask, site, caches, on, current, releasePath };
}
