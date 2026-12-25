// SPDX-License-Identifier: 0BSD
// Keep the small files of one build. Let the browser serve large downloads
// and wasm so it can reuse compiled code. The kernel keeps its image in OPFS.

import { partDigest } from "./content.ts";
import { isDigest, isFileName, type Part } from "./release.ts";
import type { Published } from "./releases.ts";

declare const BUILD: string;
/** Each path has a digest. Mutable files have a null entry. */
declare const SHELL: Record<string, string | null>;

interface Event2 extends Event {
	clientId?: string;
	resultingClientId?: string;
	waitUntil(p: Promise<unknown>): void;
	respondWith(r: Promise<Response>): void;
	request: Request;
}
const sw = globalThis as unknown as {
	addEventListener(t: string, f: (e: Event2) => void): void;
	registration: ServiceWorkerRegistration;
	clients: { get(id: string): Promise<Peer | undefined>; matchAll(options: { type: "window"; includeUncontrolled: boolean }): Promise<(Peer & { id: string; url: string })[]> };
	skipWaiting(): Promise<void>;
};

const url = (path: string) => new URL(path, sw.registration.scope).href;
// Registrations on the same origin share Cache Storage. The scene (design/src/offline.ts) keeps its pictures in the same cache.
export const PREFIX = `bunix-site:${encodeURIComponent(sw.registration.scope)}:`, NAME = PREFIX + BUILD;
/** The public versions of 24 December name their caches so, and their pages ask with "take-over". Only the root of a site had them. This goes away with the version after the next one. */
export const BEFORE = new URL(sw.registration.scope).pathname === "/" ? "bunix-shell-" : null;
const isBuild = (id: unknown): id is string => typeof id === "string" && /^[0-9a-f]{12}$/.test(id);
const shellName = (name: string) => name.startsWith(PREFIX) && isBuild(name.slice(PREFIX.length));
const files = new Map(Object.entries(SHELL).map(([path, digest]) => [url(path), digest]));
const digests = url("shell-digests"), stamp = url("installed-at"), root = url("./"), site = url("site.json");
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

	async read(e: Event2, u: string, local: () => Promise<Response | undefined>): Promise<Response> {
		const request = ++this.#requests;
		this.#readers++;
		let lookup: Promise<Response | undefined> | undefined;
		const fallback = async () => {
			const hit = this.#latest ? undefined : await (lookup ??= local());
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
			clearTimeout(late); this.#readers--;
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
	if (!Array.isArray(builds) || !builds.length || !builds.every(isBuild)) return false;
	if (!images || typeof images !== "object" || Array.isArray(images)) return false;
	const entries = Object.entries(images), names = new Set(releases);
	return entries.length > 0 && entries.every(([base, release]) => base.split("/").every(isDigest) && names.has(release));
}

/** Check a shell file both at install and when recovering a missing entry. The page itself comes anew: a host can put a script into the copy that the browser has, and call that copy unchanged. */
async function load(u: string, signal?: AbortSignal, digest = files.get(u)): Promise<Response> {
	const r = await fetch(u, { cache: u === root ? "reload" : "no-cache", signal }), type = r.headers.get("content-type") ?? "";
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
	const want = digest ?? /\/c\/([0-9a-f]{64})\/release\.json$/.exec(u)?.[1];
	if (want && await hashOf(await r.clone().arrayBuffer()) !== want) throw new Error(`${u} has wrong bytes`);
	return isolated(r);
}

async function install(repairDeadline?: AbortSignal): Promise<void> {
	const c = await caches.open(NAME), keys = new Set((await c.keys()).map((r) => r.url));
	const missing = [...files.keys()].filter((u) => !keys.has(u));
	if (!missing.length && keys.has(digests)) return;
	const stop = new AbortController();
	try {
		const signal = repairDeadline ? AbortSignal.any([repairDeadline, stop.signal]) : stop.signal;
		await Promise.all(missing.map(async (u) => c.put(u, await load(u, signal))));
		// A later worker needs the digest even if the browser loses the script.
		if (!keys.has(digests)) await c.put(digests, new Response(JSON.stringify(SHELL)));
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
		channel.port1.close(); channel.port2.close();
	}
}

/** A navigation can arrive after storage lost an entry in an installed shell. */
async function hasFiles(name: string, current: boolean): Promise<boolean> {
	const c = await caches.open(name), keys = new Set((await c.keys()).map((r) => r.url));
	if (current) return [...files.keys()].every((u) => keys.has(u));
	// Activation order helps choose a shell. Only its files are needed to open it.
	const info = await (await c.match(site))?.json();
	return info?.format === 1 && PREFIX + info.build === name && Array.isArray(info.shell) &&
		info.shell.includes("./") && info.shell.includes("site.json") && info.shell.every((f: unknown) => typeof f === "string" && keys.has(url(f)));
}

async function earlier(): Promise<[string, number][]> {
	const old: [string, number][] = [];
	for (const name of await caches.keys()) if (shellName(name) && name !== NAME) {
		const at = await caches.match(stamp, { cacheName: name });
		old.push([name, at ? Number(await at.text()) || 0 : 0]);
	}
	return old.sort((a, b) => b[1] - a[1]);
}

async function previousShell(): Promise<string | undefined> {
	for (const [name] of await earlier()) if (await hasFiles(name, false).catch(() => false)) return name;
}

async function mark(old: [string, number][]): Promise<void> {
	await (await caches.open(NAME)).put(stamp, new Response(String((old[0]?.[1] ?? 0) + 1)));
}

// A document can outlive several active workers of this registration.
const ROUTES = "bunix-routes:1:" + encodeURIComponent(sw.registration.scope);
const routes = new Map<string, string>();
let newestDocument: string | undefined;
const routeKey = (id: string) => url("shell-client/" + encodeURIComponent(id));

/** Remember the build of a fallback document across worker restarts. */
async function route(id: string): Promise<string | undefined> {
	const known = routes.get(id);
	if (known) return known;
	if (!id || id === newestDocument) return;
	const saved = await caches.match(routeKey(id), { cacheName: ROUTES }).catch(() => undefined);
	const name = await saved?.text();
	if (name && shellName(name)) return name;
	// Full storage can leave no route after the worker stops. Ask the document
	// which entry it ran. A silent document can still use the complete shell.
	const client = await sw.clients.get(id).catch(() => undefined);
	const build = client && await ask(client, "shell-build", 500);
	if (isBuild(build)) return PREFIX + build === NAME ? undefined : PREFIX + build;
	if (!(await hasFiles(NAME, true).catch(() => false))) return previousShell().catch(() => undefined);
}

/** Check only on recovery. Idle pages do no cleanup work. */
async function trimRoutes(cache: Cache, keep: string): Promise<void> {
	const prefix = routeKey("");
	for (const key of await cache.keys()) if (key.url.startsWith(prefix)) {
		const id = decodeURIComponent(key.url.slice(prefix.length));
		if (id !== keep && !await sw.clients.get(id)) {
			await cache.delete(key);
			routes.delete(id);
		}
	}
}

async function fallbackPage(e: Event2, name: string): Promise<Response | undefined> {
	const page = await caches.match(root, { cacheName: name });
	if (!page) return;
	const id = e.resultingClientId ?? "";
	routes.set(id, name);
	try {
		if (id) {
			const c = await caches.open(ROUTES);
			await c.put(routeKey(id), new Response(name));
			e.waitUntil(trimRoutes(c, id).catch(() => {}));
		}
		// The open document keeps its route while the next visit can use the repair.
		e.waitUntil(install(AbortSignal.timeout(2500)).then(async () => {
			if (!await cached(stamp)) await mark(await earlier());
		}).catch(() => {}));
	} catch {}
	return page;
}

/** Keep two earlier builds for rollback. Only this registration owns these names. */
async function dropOld(): Promise<void> {
	// Closing the last tab can activate this worker without a takeover check.
	if (!(await hasFiles(NAME, true))) return;
	const old = await earlier();
	// A restored build becomes the newest one each time it takes control.
	await mark(old);
	const extra = old.slice(2).map(([name]) => name);
	if (BEFORE) extra.push(...(await caches.keys()).filter((name) => name.startsWith(BEFORE) && isBuild(name.slice(BEFORE.length))));
	if (!extra.length) return;
	const windows = (await sw.clients.matchAll({ type: "window", includeUncontrolled: true })).filter((w) => w.url.startsWith(root));
	const key = url("open-pages"), last = old[0] && await caches.match(key, { cacheName: old[0][0] });
	const snapshot = await last?.json().catch(() => null);
	const previous = new Map<string, string[]>(snapshot?.format === 1 ? snapshot.pages : []);
	const all = [...new Set([BUILD, ...old.map(([k]) => k.slice(PREFIX.length)), ...extra.map((k) => k.slice(-12))])];
	const keep = new Set<string>();
	const pages = await Promise.all(windows.map(async (w) => {
		const build = await ask(w, "shell-build", 500);
		// A document keeps its client ID until navigation. A frozen page can
		// use any build it could have opened when we first saw that ID.
		const possible = isBuild(build) ? [build] : previous.get(w.id) ?? all;
		for (const name of possible) keep.add(name);
		return [w.id, possible] as const;
	}));
	await (await caches.open(NAME)).put(key, new Response(JSON.stringify({ format: 1, pages: pages.filter(([id]) => id) })));
	// Eviction can leave both recent shells unable to open a document.
	if (old.length > 2) for (const [name] of old) {
		if (await hasFiles(name, false)) {
			keep.add(name.slice(PREFIX.length));
			break;
		}
	}
	for (const k of extra) if (!keep.has(k.slice(-12))) await caches.delete(k);
}

/** A versioned URL can name an earlier build kept by this registration. */
async function ofOldPage(e: Event2, u: string, build: string): Promise<Response> {
	const name = PREFIX + build, hit = await caches.match(u, { cacheName: name }).catch(() => undefined);
	if (hit) return hit;
	const index = await caches.match(digests, { cacheName: name });
	const want: unknown = (await index?.json())?.[u.slice(root.length)];
	if (!isDigest(want)) {
		const previous = BEFORE && await caches.match(u, { cacheName: BEFORE + build }).catch(() => undefined);
		return previous || new Response(null, { status: 404 });
	}
	const r = await load(u, undefined, want), copy = r.clone();
	e.waitUntil(caches.open(name).then((cache) => cache.put(u, copy)).catch(() => {}));
	return r;
}

/** Several shells can contain the same release. Its URL includes its digest. */
async function keptRelease(u: string): Promise<Response | undefined> {
	for (const name of await caches.keys()) {
		if (name === NAME || !shellName(name)) continue;
		const hit = await caches.match(u, { cacheName: name });
		if (hit) return hit;
	}
}

const cached = (u: string) => caches.match(u, { cacheName: NAME }).catch(() => undefined);

async function answer(e: Event2, u: string): Promise<Response> {
	const id = e.clientId ?? "", refresh = FRESH.get(u);
	if (refresh) return refresh.read(e, u, async () => {
		const current = await cached(u);
		if (current) return current;
		const name = await route(id);
		return name ? caches.match(u, { cacheName: name }) : undefined;
	});
	if (e.request.mode !== "navigate" && files.has(u) && !u.startsWith(url("p/")) && !u.startsWith(url("c/"))) {
		const name = await route(id);
		if (name) {
			const hit = await caches.match(u, { cacheName: name });
			if (!hit) throw new Error("a file of the open page is missing");
			return hit;
		}
	}
	const hit = await cached(u);
	if (hit) return hit;
	const release = /^c\/[0-9a-f]{64}\/release\.json$/.test(u.slice(root.length));
	const kept = release && await keptRelease(u).catch(() => undefined);
	const r = kept || await load(u);
	if (files.has(u)) e.waitUntil(put(u, r.clone()));
	return r;
}

sw.addEventListener("install", (e) => e.waitUntil(install()));
// Keep earlier versioned scripts for pages that stay open across activation.
sw.addEventListener("activate", (e) => e.waitUntil(dropOld().catch(() => {})));

/** Check machine locks after the host and the installed files. */
async function takeOver(port?: MessagePort): Promise<void> {
	let activation: Promise<void> | undefined;
	try {
		const deadline = AbortSignal.timeout(2500);
		await load(site, deadline);
		await install(deadline);
		const { held, pending } = await navigator.locks.query();
		if (!held || [...held, ...pending ?? []].some((lock) => lock.name?.startsWith("bunix-machine-"))) return;
		deadline.throwIfAborted();
		activation = sw.skipWaiting();
	} catch {
		// The installed build remains usable offline.
	} finally {
		// Activation can wait for the old worker to answer this navigation.
		port?.postMessage(!!activation); port?.close();
	}
	await activation;
}

sw.addEventListener("message", (e) => {
	const { data, source, ports } = e as unknown as MessageEvent;
	if (data === "shell-build" && ports[0]) {
		ports[0].postMessage(BUILD); ports[0].close();
	} else if (BEFORE && data === "take-over") {
		e.waitUntil(takeOver());
	} else if (data === "check-navigation" && source && source === sw.registration.active && ports[0]) {
		e.waitUntil(takeOver(ports[0]));
	}
});

async function navigate(e: Event2): Promise<Response> {
	const waiting = sw.registration.waiting;
	if (waiting) {
		const [build, changing] = await Promise.all([
			ask(waiting, "shell-build", 3500), ask(waiting, "check-navigation", 3500),
		]);
		if (changing === true) {
			if (isBuild(build)) {
				const page = await caches.match(root, { cacheName: PREFIX + build }).catch(() => undefined);
				if (page) return page;
			}
			// Storage can disappear after the waiting worker checks it.
			return Response.redirect(e.request.url, 307);
		}
	}
	if (!(await hasFiles(NAME, true).catch(() => false))) {
		const name = await previousShell().catch(() => undefined);
		const page = name && await fallbackPage(e, name);
		if (page) return page;
	}
	newestDocument = e.resultingClientId;
	return answer(e, root);
}

const PAGE = /^p\/([0-9a-f]{12})\/[^/]+$/;
const PART = /^c\/[0-9a-f]{64}\/[^/]+$/;
const scriptRequest = (r: Request) => ["script", "worker", "sharedworker"].includes(r.destination);
const kept = (u: string) => caches.match(u, { cacheName: PARTS }).catch(() => undefined);

/** A desktop or runtime directory can be named by the digest of several files. */
async function scriptPart(digest: string, file: string): Promise<Part | undefined> {
	const read = async (r: Response | undefined) => {
		const part: Part | undefined = (await r?.json().catch(() => null))?.parts?.[digest];
		if (part && ["desktop", "runtime"].includes(part.role) && Number.isSafeInteger(part.bytes) && part.bytes > 0 &&
			Array.isArray(part.files) && part.files.includes(file) && part.files.every(isFileName)) return part;
	};
	const descriptor = (u: string) => u.startsWith(root) && /^c\/[0-9a-f]{64}\/release\.json$/.test(u.slice(root.length));
	for (const u of files.keys()) if (descriptor(u)) {
		const part = await read(await cached(u) ?? await load(u, AbortSignal.timeout(2500)).catch(() => undefined));
		if (part) return part;
	}
	for (const name of await caches.keys()) if (name === PARTS || shellName(name) && name !== NAME) {
		const c = await caches.open(name).catch(() => undefined);
		for (const key of await c?.keys().catch(() => []) ?? []) if (descriptor(key.url)) {
			const part = await read(await caches.match(key.url, { cacheName: name }).catch(() => undefined));
			if (part) return part;
		}
	}
}

/** Verify a script before delivering it to the browser's script loader. */
async function recoverScript(r: Request, u: string): Promise<Response> {
	const reply = await fetch(r);
	if (reply.status !== 200 || reply.redirected) throw new Error(`${u}: HTTP ${reply.status}`);
	const [, digest, file] = u.slice(root.length).split("/"), bytes = await reply.clone().arrayBuffer();
	if (await hashOf(bytes) !== digest) {
		const part = await scriptPart(digest!, file!);
		if (!part) throw new Error(`${u} has no matching release`);
		const group: [string, ArrayBuffer][] = [];
		let left = part.bytes;
		for (const name of part.files) {
			let body = bytes;
			if (name !== file) {
				const path = new URL(name, u).href;
				const other = await kept(path) ?? await fetch(path, { cache: "no-cache", signal: r.signal });
				if (other.status !== 200 || other.redirected) throw new Error(`${path}: HTTP ${other.status}`);
				body = await other.arrayBuffer();
			}
			left -= body.byteLength;
			if (left < 0) throw new Error(`${u} exceeds its release size`);
			group.push([name, body]);
		}
		if (left || await partDigest(group) !== digest) throw new Error(`${u} has wrong bytes`);
	}
	return isolated(reply, "text/javascript");
}

async function runtime(r: Request, u: string): Promise<Response> {
	const hit = await kept(u);
	// Content reads raw files to verify a whole part before storing it.
	if (!hit) return scriptRequest(r) ? recoverScript(r, u) : isolated(await fetch(r));
	// Content verified these bytes before storage. The loader knows when it needs a module.
	if (scriptRequest(r) && hit.headers.get("content-type") === "application/octet-stream") {
		return isolated(hit, "text/javascript");
	}
	return hit;
}

/** The page says its build with the request. So no tab gets the facts of another build, and nobody has to ask it. */
const siteOf = async (e: Event2, build: string): Promise<Response> =>
	await caches.match(site, { cacheName: isBuild(build) ? PREFIX + build : NAME }).catch(() => undefined) ?? answer(e, site);

sw.addEventListener("fetch", (e) => {
	const r = e.request, u = new URL(r.url), of = u.searchParams.get("of");
	if (r.method !== "GET" || !u.href.startsWith(sw.registration.scope)) return;
	u.search = u.hash = "";
	const path = u.href.slice(sw.registration.scope.length);
	if (PART.test(path) && (path.endsWith(".js") || scriptRequest(r))) return e.respondWith(runtime(r, u.href));
	const old = PAGE.exec(path);
	if (old && !files.has(u.href)) return e.respondWith(ofOldPage(e, u.href, old[1]!));
	if (r.mode === "navigate") {
		if (u.href === root || u.href === url("index.html")) e.respondWith(navigate(e));
	} else if (files.has(u.href) || PART.test(path) && path.endsWith("/release.json")) e.respondWith(of && u.href === site ? siteOf(e, of) : answer(e, u.href));
});
