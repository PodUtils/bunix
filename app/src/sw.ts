// SPDX-License-Identifier: 0BSD
// The service worker. It keeps the small files of one build and answers from
// them. The large files go past it:
//
// * V8 keeps the compiled code of a wasm file only if the file comes from the
//   network stack, not from a service worker.
// * The kernel's worker keeps the image itself, with a hash for each chunk.

declare const SHELL: string[];
declare const BUILD: string;

interface Event2 extends Event {
	waitUntil(p: Promise<unknown>): void;
	respondWith(r: Promise<Response>): void;
	request: Request;
	data: unknown;
}
const sw = globalThis as unknown as {
	addEventListener(t: string, f: (e: Event2) => void): void;
	registration: { scope: string };
	clients: { claim(): Promise<void> };
	skipWaiting(): Promise<void>;
};

const PREFIX = "bunix-page-", NAME = PREFIX + BUILD;
const url = (path: string) => new URL(path, sw.registration.scope).href;
const files = new Set(SHELL.map(url));

/** The same answer with the headers that give the page its isolation. */
function isolated(r: Response): Response {
	const headers = new Headers(r.headers);
	headers.set("cross-origin-opener-policy", "same-origin");
	headers.set("cross-origin-embedder-policy", "require-corp");
	headers.set("cross-origin-resource-policy", "same-origin");
	return new Response(r.body, { status: r.status, statusText: r.statusText, headers });
}

/** What a file must be. Some hosts give a page of text for a file that is not there. */
const KIND: [RegExp, RegExp][] = [[/\.js$/, /javascript/], [/\.css$/, /css/], [/\.json$/, /json/], [/\.wasm$/, /wasm/]];

async function install(): Promise<void> {
	const c = await caches.open(NAME);
	// Not from the HTTP cache: site.json and the page have the same name in each build.
	await Promise.all([...files].map(async (u) => {
		const r = await fetch(u, { cache: "no-cache" }), type = r.headers.get("content-type") ?? "";
		if (!r.ok || r.redirected || KIND.some(([name, is]) => name.test(u) && !is.test(type))) throw new Error(`${u}: HTTP ${r.status} ${type}`);
		// In the middle of a deployment, the site can already be another build than this worker.
		if (u === url("site.json") && (await r.clone().json() as { build?: string }).build !== BUILD) throw new Error("the site is another build now");
		await c.put(u, isolated(r));
	}));
	await c.put(url("installed-at"), new Response(String(Date.now())));
}

/** This cache and the one of the build before it: a tab can still be open with the old page. */
async function dropOld(): Promise<void> {
	const old: [string, number][] = [];
	for (const k of await caches.keys()) if (k.startsWith(PREFIX) && k !== NAME) {
		const at = await (await caches.open(k)).match(url("installed-at"));
		old.push([k, at ? Number(await at.text()) : 0]);
	}
	for (const [k] of old.sort((a, b) => b[1] - a[1]).slice(1)) await caches.delete(k);
}

/** A script of the page of another build that is still open. */
async function ofOldPage(r: Request): Promise<Response> {
	for (const k of await caches.keys()) {
		const hit = k.startsWith(PREFIX) ? await (await caches.open(k)).match(r.url) : undefined;
		if (hit) return hit;
	}
	return isolated(await fetch(r));
}

async function answer(e: Event2): Promise<Response> {
	const u = new URL(e.request.url);
	u.search = u.hash = "";
	const c = await caches.open(NAME), hit = await c.match(e.request.mode === "navigate" ? url("./") : u.href);
	if (u.href === url("config.json")) {
		// The owner of the site changes it without a new build. Without internet, or after a second, the kept one is good.
		const now = fetch(u.href, { cache: "no-cache" }).then(async (r) => {
			if (!r.ok || !/json/.test(r.headers.get("content-type") ?? "")) throw new Error("no config");
			await c.put(u.href, isolated(r.clone()));
			return isolated(r);
		});
		if (!hit) return now;
		return Promise.race([now, new Promise<Response>((r) => setTimeout(r, 1000, hit))]).catch(() => hit);
	}
	if (hit) return hit;
	return isolated(await fetch(e.request));
}

sw.addEventListener("install", (e) => e.waitUntil(install()));
sw.addEventListener("activate", (e) => e.waitUntil((async () => {
	await dropOld();
	await sw.clients.claim();
})()));
sw.addEventListener("message", (e) => { if (e.data === "take-over") void sw.skipWaiting(); });
/** The scripts of the runtime of a release: the kept copy (content.ts), so that a machine starts without internet. */
const PAGE = /\/p\/[0-9a-f]+\/[^/]+$/;
const RUNTIME = /\/c\/[0-9a-f]{64}\/[^/]+\.js$/;
async function runtime(r: Request): Promise<Response> {
	const hit = await (await caches.open("bunix-content")).match(r.url);
	return hit ?? isolated(await fetch(r));
}

sw.addEventListener("fetch", (e) => {
	const r = e.request, u = new URL(r.url);
	if (r.method !== "GET" || !u.href.startsWith(sw.registration.scope)) return;
	u.search = u.hash = "";
	if (RUNTIME.test(u.pathname)) return e.respondWith(runtime(r));
	if (PAGE.test(u.pathname) && !files.has(u.href)) return e.respondWith(ofOldPage(r));
	if (r.mode === "navigate" ? u.href === url("./") || u.href === url("index.html") : files.has(u.href)) e.respondWith(answer(e));
});
