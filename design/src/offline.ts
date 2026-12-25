// SPDX-License-Identifier: 0BSD
// Cache only pictures and code requested by a visitor. Setup can run without them.
// The caches of the page, so that the pictures go when their build goes.
import { BEFORE, NAME as cacheName, PREFIX as prefix } from "../../app/src/sw.ts";

declare const BUILD: string;
declare const SCENE_HASHES: Record<string, string>;

interface SceneFetch extends Event {
	request: Request;
	respondWith(response: Promise<Response>): void;
}

const scope = globalThis as unknown as {
	registration: { scope: string };
	addEventListener(type: "message", listener: (e: { data: unknown; waitUntil(work: Promise<unknown>): void }) => void): void;
	addEventListener(type: "fetch", listener: (e: SceneFetch) => void): void;
};
const base = new URL(`p/${BUILD}/`, scope.registration.scope).href;

async function read(request: Request, hash: string): Promise<Response> {
	const cache = await caches.open(cacheName).catch(() => null);
	const kept = await cache?.match(request);
	if (kept) return kept;
	const r = await fetch(request);
	if (r.ok && !r.redirected) {
		const bytes = await r.clone().arrayBuffer();
		const digest = await crypto.subtle.digest("SHA-256", bytes);
		const hex = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("");
		if (hex !== hash) return Response.error();
		await cache?.put(request, r.clone()).catch(() => {});
	}
	return r;
}

function hashOf(url: string): string | undefined {
	if (!url.startsWith(base)) return;
	const path = url.slice(base.length);
	return Object.hasOwn(SCENE_HASHES, path) ? SCENE_HASHES[path] : undefined;
}

scope.addEventListener("message", e => {
	const data = e.data;
	if (!data || typeof data !== "object" || !("scene" in data) || typeof data.scene !== "string") return;
	const hash = hashOf(data.scene);
	if (hash) e.waitUntil(read(new Request(data.scene), hash).catch(() => {}));
});

scope.addEventListener("fetch", e => {
	const r = e.request;
	if (r.method !== "GET") return;
	const hash = hashOf(r.url);
	if (hash) return e.respondWith(read(r, hash));
	// An old page is open still: its own pictures, from the cache of its build.
	const old = r.url.startsWith(scope.registration.scope) && /^p\/([0-9a-f]+)\/scene\//.exec(r.url.slice(scope.registration.scope.length))?.[1];
	const kept = async () => {
		for (const name of [prefix, BEFORE]) {
			const hit = name && await caches.match(r, { cacheName: name + old }).catch(() => undefined);
			if (hit) return hit;
		}
		return fetch(r);
	};
	if (old && old !== BUILD) e.respondWith(kept());
});

export {};
