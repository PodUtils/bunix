// SPDX-License-Identifier: 0BSD
// Keep the guides after the Linux page can open offline.
import { NAME } from "../../app/src/sw.ts";

import { guidePage, type GuideArchive } from "./archive.ts";

declare const BUILD: string;
declare const HASHES: Record<string, string>;
const worker = globalThis as unknown as {
	registration: { scope: string; active: ServiceWorker | null };
	addEventListener(type: "activate", run: () => void): void;
	addEventListener(type: "message", run: (event: { data: unknown; waitUntil(work: Promise<void>): void }) => void): void;
	addEventListener(type: "fetch", run: (event: { request: Request; waitUntil(work: Promise<void>): void; respondWith(reply: Promise<Response>): void }) => void): void;
};

const base = `p/${BUILD}/`;
const archivePath = base + "help-pages.json";
const archiveURL = new URL(archivePath, worker.registration.scope).href;

async function saveArchive(): Promise<void> {
	const cache = await caches.open(NAME);
	if (await cache.match(archiveURL)) return;
	const r = await fetch(archiveURL, { cache: "no-cache", redirect: "error", signal: AbortSignal.timeout(30000) });
	if (!r.ok || !r.headers.get("content-type")?.includes("json")) return;
	const bytes = await r.arrayBuffer();
	const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
	if (Array.from(digest, b => b.toString(16).padStart(2, "0")).join("") !== HASHES[archivePath]) return;
	await cache.put(archiveURL, new Response(bytes, { headers: { "Content-Type": "application/json" } }));
}

let saving: Promise<void> | undefined;
function keepArchive(): Promise<void> {
	return saving ??= saveArchive().catch(() => {}).finally(() => { saving = undefined; });
}

// A separate event keeps the download alive without delaying activation.
worker.addEventListener("activate", () => worker.registration.active?.postMessage("save-guides"));
worker.addEventListener("message", event => {
	if (event.data === "save-guides") event.waitUntil(keepArchive());
});

function html(body: BodyInit | null, init: ResponseInit = {}): Response {
	const headers = new Headers(init.headers);
	headers.set("Content-Type", "text/html; charset=utf-8");
	headers.set("Cross-Origin-Opener-Policy", "same-origin");
	headers.set("Cross-Origin-Embedder-Policy", "require-corp");
	headers.set("Cross-Origin-Resource-Policy", "same-origin");
	return new Response(body, { ...init, headers });
}

async function kept(path: string): Promise<Response | null> {
	const archive = await caches.match(archiveURL, { cacheName: NAME });
	if (!archive) return null;
	const guides = await archive.json() as GuideArchive;
	const key = path.replace(/index\.html$/, "").replace(/\/?$/, "/");
	if (!Object.hasOwn(guides.pages, key)) return null;
	if (!path.endsWith("/") && !path.endsWith("/index.html")) {
		return Response.redirect(new URL(key, worker.registration.scope));
	}
	return html(guidePage(guides, key).replaceAll("%BASE%", base));
}

async function guide(request: Request, path: string): Promise<Response> {
	const stop = new AbortController();
	const signal = AbortSignal.any([request.signal, stop.signal]);
	let cached: Promise<Response | null> | undefined;
	const read = () => cached ??= kept(path).catch(() => null);
	const remote = fetch(request, { cache: "no-cache", signal }).then(async response => {
		if (response.ok && !response.redirected && response.headers.get("content-type")?.includes("text/html")) {
			return html(await response.arrayBuffer(), { status: response.status, headers: response.headers });
		}
		return response;
	}).catch(() => Response.error());
	let timer: ReturnType<typeof setTimeout> | undefined, finished = false;
	try {
		// A slow connection must not hold up instructions already on this PC.
		const slow = new Promise<Response>(resolve => {
			timer = setTimeout(async () => {
				const copy = await read();
				if (copy && !finished) { resolve(copy); stop.abort(); }
			}, 1200);
		});
		return await Promise.race([slow, remote.then(async response =>
			response.status && response.status < 500 && response.status !== 429 ? response : await read() ?? response)]);
	} finally {
		finished = true;
		clearTimeout(timer);
	}
}

worker.addEventListener("fetch", event => {
	const { request } = event;
	if (request.method !== "GET" || request.mode !== "navigate") return;
	const url = new URL(request.url);
	url.hash = url.search = "";
	const scope = worker.registration.scope;
	if (!url.href.startsWith(scope)) return;
	const path = url.href.slice(scope.length);
	if (path !== "help" && !path.startsWith("help/")) return;
	event.respondWith(guide(request, path));
	event.waitUntil(keepArchive());
});
