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

async function install(): Promise<void> {
	const c = await caches.open(NAME);
	// Not from the HTTP cache: site.json and the page have the same name in each build.
	await Promise.all([...files].map(async (u) => {
		const r = await fetch(u, { cache: "no-cache" });
		if (!r.ok || r.redirected) throw new Error(`${u}: HTTP ${r.status}`);
		await c.put(u, isolated(r));
	}));
}

async function answer(e: Event2): Promise<Response> {
	const u = new URL(e.request.url);
	u.search = u.hash = "";
	const c = await caches.open(NAME), hit = await c.match(e.request.mode === "navigate" ? url("./") : u.href);
	if (hit) return hit;
	return isolated(await fetch(e.request));
}

sw.addEventListener("install", (e) => e.waitUntil(install()));
sw.addEventListener("activate", (e) => e.waitUntil((async () => {
	for (const k of await caches.keys()) if (k.startsWith(PREFIX) && k !== NAME) await caches.delete(k);
	await sw.clients.claim();
})()));
sw.addEventListener("message", (e) => { if (e.data === "take-over") void sw.skipWaiting(); });
/** The scripts of the runtime of a release: the kept copy (content.ts), so that a machine starts without internet. */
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
	if (r.mode === "navigate" ? u.href === url("./") || u.href === url("index.html") : files.has(u.href)) e.respondWith(answer(e));
});
