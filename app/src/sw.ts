// SPDX-License-Identifier: 0BSD
// The service worker. It keeps the small files of one build and answers from
// them. The large files go past it:
//
// * V8 keeps the compiled code of a wasm file only if the file comes from the
//   network stack, not from a service worker.
// * The kernel's worker keeps the image itself, with a hash for each chunk.

import { LauncherCatalog } from "./windows/catalog.ts";
import { lockHolder, relayRequest, type RelayOptions } from "./windows/relay.ts";
import { windowResource } from "./windows/resources.ts";

declare const SHELL: string[];
declare const BUILD: string;
/** The SHA-256 of each script of the build, by its path. */
declare const HASHES: Record<string, string>;

interface Event2 extends Event {
	waitUntil(p: Promise<unknown>): void;
	respondWith(r: Promise<Response>): void;
	request: Request;
	data: unknown;
	source: { type?: string; url?: string } | null;
	ports: readonly MessagePort[];
}
const sw = globalThis as unknown as {
	addEventListener(t: string, f: (e: Event2) => void): void;
	registration: { scope: string };
	clients: { claim(): Promise<void>; matchAll(o: { type: "window" }): ReturnType<RelayOptions["windows"]> };
	skipWaiting(): Promise<void>;
};

const base = new URL(sw.registration.scope);
export const PREFIX = "bunix-shell-", NAME = PREFIX + BUILD;
const OLDEST = "bunix-page-";
const url = (path: string) => new URL(path, sw.registration.scope).href;
const files = new Set(SHELL.map(url)), hashes = new Map(Object.entries(HASHES).map(([p, h]) => [url(p), h]));
/** What the site changes without a new build of the page, and how long the kept copy waits for the network (ms). */
const FRESH = new Map([[url("config.json"), 1000], [url("releases.json"), 10_000]]);
/** The parts of releases, whose hashes the page compared (content.ts). */
const PARTS = "bunix-parts";

/** The same answer with the headers that give the page its isolation. */
function isolated(r: Response): Response {
	const headers = new Headers(r.headers);
	headers.set("cross-origin-opener-policy", "same-origin");
	headers.set("cross-origin-embedder-policy", "require-corp");
	headers.set("cross-origin-resource-policy", "same-origin");
	return new Response(r.body, { status: r.status, statusText: r.statusText, headers });
}

const hashOf = async (b: ArrayBuffer) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", b)), (x) => x.toString(16).padStart(2, "0")).join("");

/** What a file must be. Some hosts give a page of text for a file that is not there. */
const KIND: [RegExp, RegExp][] = [[/\/$/, /html/], [/\.\w+$/, /^(?!text\/html)/], [/\.js$/, /javascript/], [/\.css$/, /css/], [/\.json$/, /json/], [/\.wasm$/, /wasm/]];

async function install(): Promise<void> {
	const c = await caches.open(NAME);
	// Not from the HTTP cache: site.json and the page have the same name in each build.
	await Promise.all([...files].map(async (u) => {
		const r = await fetch(u, { cache: "no-cache" }), type = r.headers.get("content-type") ?? "";
		if (!r.ok || r.redirected || KIND.some(([name, is]) => name.test(u) && !is.test(type))) throw new Error(`${u}: HTTP ${r.status} ${type}`);
		// In the middle of a deployment, the site can already be another build than this worker.
		if ([url("site.json"), url("./")].includes(u) && !(await r.clone().text()).includes(BUILD)) throw new Error("the site is another build now");
		const want = hashes.get(u);
		if (want && await hashOf(await r.clone().arrayBuffer()) !== want) throw new Error(`${u} has wrong bytes`);
		await c.put(u, isolated(r));
	}));
	await c.put(url("installed-at"), new Response(String(Date.now())));
}

/** Keep the caches of the last builds: a tab can still be open with an old page. The host keeps as many (deploy/). */
const OLD_BUILDS = 2;
async function dropOld(): Promise<void> {
	const old: [string, number][] = [];
	for (const k of await caches.keys()) if (k.startsWith(PREFIX) && k !== NAME) {
		const at = await (await caches.open(k)).match(url("installed-at"));
		old.push([k, at ? Number(await at.text()) : 0]);
	}
	for (const [k] of old.sort((a, b) => b[1] - a[1]).slice(OLD_BUILDS)) await caches.delete(k);
}

/** A script of the page of another build that is still open. */
async function ofOldPage(r: Request): Promise<Response> {
	for (const k of await caches.keys()) {
		const hit = k.startsWith(PREFIX) || k.startsWith(OLDEST) ? await (await caches.open(k)).match(r.url) : undefined;
		if (hit) return hit;
	}
	return isolated(await fetch(r));
}

async function answer(e: Event2): Promise<Response> {
	const u = new URL(e.request.url);
	u.search = u.hash = "";
	const c = await caches.open(NAME), hit = await c.match(e.request.mode === "navigate" ? url("./") : u.href);
	const ms = FRESH.get(u.href);
	if (ms !== undefined) {
		const now = fetch(u.href, { cache: "no-cache" }).then(async (r) => {
			if (!r.ok) throw new Error(`${u.href}: HTTP ${r.status}`);
			// A page of text, or half of the file, does not take the place of the good copy.
			const text = JSON.parse(await r.clone().text()) as unknown;
			if (typeof text !== "object" || text === null) throw new Error(`${u.href} has no settings`);
			await c.put(u.href, isolated(r.clone())).catch(() => {});
			return isolated(r);
		});
		if (!hit) return now;
		return Promise.race([now, new Promise<Response>((r) => setTimeout(r, ms, hit))]).catch(() => hit);
	}
	if (hit) return hit;
	return isolated(await fetch(e.request));
}

sw.addEventListener("install", (e) => e.waitUntil(install()));
sw.addEventListener("activate", (e) => e.waitUntil((async () => {
	await dropOld();
	await sw.clients.claim();
})()));
sw.addEventListener("message", (e) => {
	if (e.data === "take-over") return void sw.skipWaiting();
	// A browser window with a program looks for the page that has its machine.
	const work = relayRequest({ base, windows: () => sw.clients.matchAll({ type: "window" }), holder: lockHolder }, e);
	if (work) e.waitUntil(work);
});

/** The document of the browser windows with programs. Their addresses and shortcuts are made here, so no host needs a file for them. Only a program with a record for the Start menu has a manifest. */
const viewer = (known: boolean) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="script-src 'self' blob: 'wasm-unsafe-eval'; object-src 'none'; base-uri 'none'"><title>bunix</title>${known ? '<link rel="manifest" href="manifest.webmanifest">' : ""}</head><body><script type="module" src="${new URL(`p/${BUILD}/viewer.js`, sw.registration.scope).pathname}"></script></body></html>`;
const programs = {
	base, catalog: new LauncherCatalog(),
	shell: (_: unknown, known: boolean) => Promise.resolve(new Response(viewer(known), { headers: { "content-type": "text/html; charset=utf-8" } })),
	defaultIcon: async (n: number) => await (await caches.open(NAME)).match(url(`icon-${n}.png`)) ?? fetch(url(`icon-${n}.png`)),
};
/** The scripts of the runtime of a release: the kept copy (content.ts), so that a machine starts without internet. */
const PAGE = /\/p\/[0-9a-f]+\/[^/]+$/;
const RUNTIME = /\/c\/[0-9a-f]{64}\/[^/]+\.js$/;
async function runtime(r: Request): Promise<Response> {
	const hit = await (await caches.open(PARTS)).match(r.url);
	return hit ?? isolated(await fetch(r));
}

sw.addEventListener("fetch", (e) => {
	const r = e.request, u = new URL(r.url);
	if (r.method !== "GET" || !u.href.startsWith(sw.registration.scope)) return;
	const program = windowResource(programs, r);
	if (program) return e.respondWith(program);
	u.search = u.hash = "";
	if (RUNTIME.test(u.pathname)) return e.respondWith(runtime(r));
	if (PAGE.test(u.pathname) && !files.has(u.href)) return e.respondWith(ofOldPage(r));
	if (r.mode === "navigate" ? u.href === url("./") || u.href === url("index.html") : files.has(u.href)) e.respondWith(answer(e));
});
