// SPDX-License-Identifier: 0BSD
// Keep the small files of one build. Let the browser serve large downloads
// and wasm so it can reuse compiled code. The kernel keeps its image in OPFS.

import { isDigest } from "./release.ts";
import type { Published } from "./releases.ts";

declare const BUILD: string;
/** Each path has a digest. Mutable files have a null entry. */
declare const SHELL: Record<string, string | null>;

interface Event2 extends Event {
	waitUntil(p: Promise<unknown>): void;
	respondWith(r: Promise<Response>): void;
	request: Request;
}
const sw = globalThis as unknown as {
	addEventListener(t: string, f: (e: Event2) => void): void;
	registration: ServiceWorkerRegistration;
	clients: { matchAll(options: { type: "window"; includeUncontrolled: boolean }): Promise<(Peer & { url: string })[]> };
	skipWaiting(): Promise<void>;
};

const url = (path: string) => new URL(path, sw.registration.scope).href;
// Registrations on the same origin share Cache Storage. The scene (design/src/offline.ts) keeps its pictures in the same cache.
export const PREFIX = `bunix-site:${encodeURIComponent(sw.registration.scope)}:`, NAME = PREFIX + BUILD;
/** The version of 24 December (build 7035c94f249f) names its cache so, and its page asks with "take-over". It has only the root of a site. This goes away with the version after the next one. */
const BEFORE = new URL(sw.registration.scope).pathname === "/" ? "bunix-shell-" : null;
const files = new Map(Object.entries(SHELL).map(([path, digest]) => [url(path), digest]));
const stamp = url("installed-at"), root = url("./"), site = url("site.json");
async function put(u: string, copy: Response): Promise<void> {
	try { await (await caches.open(NAME)).put(u, copy); } catch {}
}

/** Keep the latest checked request, even when reads or writes finish out of order. */
class Refresh {
	readonly ms: number;
	#requests = 0;
	#readers = 0;
	#checked = 0;
	#latest?: Response;
	#writing?: Promise<void>;

	constructor(ms: number) { this.ms = ms; }

	async read(e: Event2, u: string): Promise<Response> {
		const request = ++this.#requests;
		this.#readers++;
		let lookup: Promise<Response | undefined> | undefined;
		const fallback = async () => {
			const hit = this.#latest ? undefined : await (lookup ??= cached(u));
			return this.#latest?.clone() ?? hit;
		};
		const stop = new AbortController();
		let checked: Response | undefined, late: ReturnType<typeof setTimeout> | undefined;
		try {
			const now = load(u, stop.signal).then((r) => {
				stop.signal.throwIfAborted();
				e.waitUntil(this.#save(u, request, r));
				checked = r;
				return r;
			});
			// Consult storage only if the site fails or takes too long.
			const deadline = new Promise<void>((resolve) => { late = setTimeout(resolve, this.ms); });
			const slow = deadline.then(async () => await fallback() ?? now);
			const reply = await Promise.race([now, slow]);
			if (!checked) stop.abort();
			if (checked && this.#checked === request) return checked;
			return this.#latest?.clone() ?? reply;
		} catch (err) {
			const kept = await fallback();
			if (kept) return kept;
			throw err;
		} finally {
			clearTimeout(late);
			this.#readers--;
			if (!this.#readers && !this.#writing) this.#latest = undefined;
		}
	}

	#save(u: string, request: number, response: Response): Promise<void> {
		if (request < this.#checked) return Promise.resolve();
		this.#checked = request;
		this.#latest = response.clone();
		return this.#writing ??= this.#flush(u);
	}

	async #flush(u: string): Promise<void> {
		let next: Response;
		do {
			next = this.#latest!;
			await put(u, next.clone());
		} while (this.#latest !== next);
		this.#writing = undefined;
		if (!this.#readers) this.#latest = undefined;
	}
}

const FRESH = new Map([[url("config.json"), new Refresh(1000)], [url("releases.json"), new Refresh(10_000)]]);
const PARTS = "bunix-parts";

/** Give a cached response the headers that isolate the document and workers. */
function isolated(r: Response, type?: string): Response {
	const headers = new Headers(r.headers);
	if (type) headers.set("content-type", type);
	headers.set("cross-origin-opener-policy", "same-origin");
	headers.set("cross-origin-embedder-policy", "require-corp");
	headers.set("cross-origin-resource-policy", "same-origin");
	return new Response(r.body, { status: r.status, statusText: r.statusText, headers });
}

const hashOf = async (b: ArrayBuffer) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", b)), (x) => x.toString(16).padStart(2, "0")).join("");

/** Some static hosts serve index.html for missing files. */
const JS = /^(?:(?:application|text)\/(?:x-)?(?:ecmascript|javascript)|text\/(?:javascript1\.[0-5]|jscript|livescript))$/;
const KIND: [RegExp, RegExp][] = [
	[/\/$/, /^text\/html$/], [/\.\w+$/, /^(?!text\/html$)/],
	[/\.js$/, JS], [/\.css$/, /^text\/css$/], [/\.json$/, /^(?:application|text)\/(?:[\w.+-]+\+)?json$/], [/\.wasm$/, /^application\/wasm$/],
];

/** Keep the list that can still find a published release for a saved disk. */
function published(value: object): boolean {
	const { format, releases, builds, images } = value as Partial<Published>;
	if (format !== 1 || !Array.isArray(releases) || !releases.length || !releases.every(isDigest)) return false;
	if (!Array.isArray(builds) || !builds.length || !builds.every((b) => typeof b === "string" && /^[0-9a-f]{12}$/.test(b))) return false;
	if (!images || typeof images !== "object" || Array.isArray(images)) return false;
	const entries = Object.entries(images), names = new Set(releases);
	return entries.length > 0 && entries.every(([image, release]) => isDigest(image) && names.has(release));
}

/** Check a shell file both at install and when recovering a missing entry. */
async function load(u: string, signal?: AbortSignal): Promise<Response> {
	const r = await fetch(u, { cache: "no-cache", signal }), type = r.headers.get("content-type") ?? "";
	const mime = type.split(";", 1)[0]!.trim().toLowerCase();
	if (r.status !== 200 || r.redirected || KIND.some(([name, is]) => name.test(u) && !is.test(mime))) throw new Error(`${u}: HTTP ${r.status} ${type}`);
	if (u === site) {
		const s = await r.clone().json();
		if (s?.format !== 1 || s.build !== BUILD || !/^[0-9a-f]{64}$/.test(s.release) || !files.has(url(`c/${s.release}/release.json`))) throw new Error("the site is another build now");
	} else if (u === root) {
		const html = (await r.clone().text()).replace(/<!--[\s\S]*?-->/g, "");
		const scripts = [...html.matchAll(/<script\b[^>]*?\ssrc="([^"]+)"/gi)].map((m) => m[1]!), own = `p/${BUILD}/`;
		if (!scripts.includes(`${own}app.js`) || !scripts.every((s) => s.startsWith(own))) throw new Error("the page is another build now");
	} else if (FRESH.has(u)) {
		const value: unknown = await r.clone().json();
		if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${u} has no settings`);
		if (u === url("releases.json") && !published(value)) throw new Error("invalid list of published releases");
	}
	const want = files.get(u) ?? /\/c\/([0-9a-f]{64})\/release\.json$/.exec(u)?.[1];
	if (want && await hashOf(await r.clone().arrayBuffer()) !== want) throw new Error(`${u} has wrong bytes`);
	return isolated(r);
}

async function install(repairDeadline?: AbortSignal): Promise<void> {
	const c = await caches.open(NAME), keys = new Set((await c.keys()).map((r) => r.url));
	const missing = [...files.keys()].filter((u) => !keys.has(u));
	if (!missing.length) return;
	const stop = new AbortController();
	try {
		const signal = repairDeadline ? AbortSignal.any([repairDeadline, stop.signal]) : stop.signal;
		await Promise.all(missing.map(async (u) => c.put(u, await load(u, signal))));
	} catch (e) {
		stop.abort();
		// A second navigation can finish a repair while the first one waits.
		if (!repairDeadline && !keys.size) await caches.delete(NAME);
		throw e;
	}
}

interface Peer {
	postMessage(message: string, ports: MessagePort[]): void;
}

async function ask(peer: Peer, message: string, ms: number): Promise<unknown> {
	const channel = new MessageChannel();
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await new Promise((resolve) => {
			timer = setTimeout(resolve, ms, null);
			channel.port1.onmessage = ({ data }) => resolve(data);
			peer.postMessage(message, [channel.port2]);
		});
	} catch {
		return null;
	} finally {
		clearTimeout(timer);
		channel.port1.close();
		channel.port2.close();
	}
}

/** Keep two earlier builds for rollback. Only this registration owns these names. */
async function dropOld(): Promise<void> {
	const old: [string, number][] = [];
	for (const k of await caches.keys()) if (k.startsWith(PREFIX) && k !== NAME) {
		const at = await (await caches.open(k)).match(stamp);
		old.push([k, at ? Number(await at.text()) || 0 : 0]);
	}
	old.sort((a, b) => b[1] - a[1]);
	// A restored build becomes the newest one each time it takes control.
	const order = (old[0]?.[1] ?? 0) + 1;
	await (await caches.open(NAME)).put(stamp, new Response(String(order)));
	const extra = [...old.slice(2).map(([k]) => k), ...BEFORE ? (await caches.keys()).filter((k) => k.startsWith(BEFORE)) : []];
	if (!extra.length) return;
	const windows = await sw.clients.matchAll({ type: "window", includeUncontrolled: true });
	const builds = await Promise.all(windows.filter((w) => w.url.startsWith(root)).map((w) => ask(w, "shell-build", 500)));
	// A page can be loading or frozen. Keep its files until it can answer.
	if (builds.some((b) => typeof b !== "string" || !/^[0-9a-f]{12}$/.test(b))) return;
	for (const k of extra) if (!builds.includes(k.slice(-12))) await caches.delete(k);
}

/** A versioned URL can name an earlier build kept by this registration. */
async function ofOldPage(r: Request, u: string, build: string): Promise<Response> {
	const of = (cacheName: string) => caches.match(u, { cacheName }).catch(() => undefined), hit = await of(PREFIX + build) ?? (BEFORE ? await of(BEFORE + build) : undefined);
	return hit ?? isolated(await fetch(r));
}

const cached = (u: string) => caches.match(u, { cacheName: NAME }).catch(() => undefined);

async function answer(e: Event2, u: string): Promise<Response> {
	const refresh = FRESH.get(u);
	if (refresh) return refresh.read(e, u);
	const hit = await cached(u);
	if (hit) return hit;
	const r = await load(u);
	e.waitUntil(put(u, r.clone()));
	return r;
}

sw.addEventListener("install", (e) => e.waitUntil(install()));
// Keep earlier versioned scripts for pages that stay open across activation.
sw.addEventListener("activate", (e) => e.waitUntil(dropOld().catch(() => {})));

/** Replace the active build now, if that takes nothing from anybody: no tab has a machine or waits for one, the host has this build, and all its files are here. */
async function takeOver(): Promise<boolean> {
	try {
		// The host can roll back after this worker finished installing.
		const deadline = AbortSignal.timeout(2500);
		await load(site, deadline);
		// Storage can lose a file while a finished install waits for a navigation.
		await install(deadline);
		const { held, pending } = await navigator.locks.query();
		if (!held || [...held, ...pending ?? []].some((lock) => lock.name?.startsWith("bunix-machine-"))) return false;
		deadline.throwIfAborted();
		await sw.skipWaiting();
		return true;
	} catch {
		// The installed build remains usable offline.
		return false;
	}
}

// A navigation handled by the active worker requests this change, or a page of the version before.
sw.addEventListener("message", (e) => {
	const { data, source, ports } = e as unknown as MessageEvent;
	if (BEFORE && data === "take-over") return e.waitUntil(takeOver());
	if (data !== "check-navigation" || !source || source !== sw.registration.active || !ports[0]) return;
	const port = ports[0];
	e.waitUntil(takeOver().then((changed) => {
		port.postMessage(changed);
		port.close();
	}));
});

async function navigate(e: Event2): Promise<Response> {
	const waiting = sw.registration.waiting;
	if (waiting && await ask(waiting, "check-navigation", 3500) === true) {
		return Response.redirect(e.request.url, 307);
	}
	return answer(e, root);
}

const PAGE = /^p\/([0-9a-f]+)\/[^/]+$/;
const PART = /^c\/[0-9a-f]{64}\/[^/]+$/;
const scriptRequest = (r: Request) => ["script", "worker", "sharedworker"].includes(r.destination);
const kept = (u: string) => caches.match(u, { cacheName: PARTS }).catch(() => undefined);

async function runtime(r: Request, u: string): Promise<Response> {
	const hit = await kept(u);
	if (!hit) return isolated(await fetch(r));
	// A verified desktop part can name a module without a .js suffix.
	if (scriptRequest(r) && hit.headers.get("content-type") === "application/octet-stream" && await kept(new URL("desktop.json", u).href)) {
		return isolated(hit, "text/javascript");
	}
	return hit;
}

sw.addEventListener("fetch", (e) => {
	const r = e.request, u = new URL(r.url);
	if (r.method !== "GET" || !u.href.startsWith(sw.registration.scope)) return;
	u.search = u.hash = "";
	const path = u.href.slice(sw.registration.scope.length);
	if (PART.test(path) && (path.endsWith(".js") || scriptRequest(r))) return e.respondWith(runtime(r, u.href));
	const old = PAGE.exec(path);
	if (old && !files.has(u.href)) return e.respondWith(ofOldPage(r, u.href, old[1]!));
	if (r.mode === "navigate") {
		if (u.href === root || u.href === url("index.html")) e.respondWith(navigate(e));
	} else if (files.has(u.href)) e.respondWith(answer(e, u.href));
});
