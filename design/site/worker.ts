// SPDX-License-Identifier: 0BSD
// The Linux worker keeps the verified guide archive with the other files of this build.
import { NAME } from "../../app/src/sw.ts";

import { guidePage, type GuideArchive } from "./archive.ts";

declare const BUILD: string;
const worker = globalThis as unknown as {
	registration: { scope: string };
	addEventListener(type: "fetch", run: (event: { request: Request; respondWith(reply: Promise<Response>): void }) => void): void;
};

function html(body: BodyInit | null, init: ResponseInit = {}): Response {
	const headers = new Headers(init.headers);
	headers.set("Content-Type", "text/html; charset=utf-8");
	headers.set("Cross-Origin-Opener-Policy", "same-origin");
	headers.set("Cross-Origin-Embedder-Policy", "require-corp");
	headers.set("Cross-Origin-Resource-Policy", "same-origin");
	return new Response(body, { ...init, headers });
}

async function kept(path: string): Promise<Response | null> {
	const base = `p/${BUILD}/`;
	const archive = await caches.match(new URL(base + "help-pages.json", worker.registration.scope), { cacheName: NAME });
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
			response.status && response.status < 500 ? response : await read() ?? response)]);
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
	if (path === "help" || path.startsWith("help/")) event.respondWith(guide(request, path));
});
