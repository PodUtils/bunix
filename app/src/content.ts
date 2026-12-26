// SPDX-License-Identifier: 0BSD
// The content of releases in the browser. Each part is known by its SHA-256.
// A kept copy is good for each release that names it, whatever the address
// was, and it goes away only when no machine and no page needs it.
//
// The small and the wasm files are in the Cache API. The image is in the
// chunk store of mem/, in a directory with its hash as the name.

import { CodedError, codeOf } from "../../mem/src/codes.ts";
import { storageRoot } from "../../mem/src/files.ts";
import { contentPath, digestOf, isDigest, isFileName, isPiece, parseRelease, type Digest, type Named, type Release } from "./release.ts";

/** Only this class puts something in here, after a comparison with its hash. sw.ts reads it. */
export const CACHE = "bunix-parts";
/** An import holds it with others, and a clean-up alone: so nothing goes between the look for a part and its use. */
const LOCK = "bunix-content";
const SETUP = "bunix-setup-parts:";
export const BUCKET = "web-disk";
export const contentRoot = async () => await storageRoot(BUCKET) as unknown as FileSystemDirectoryHandle;
const IMAGES = "images";
/** The chunk stores of the images, in the bucket: under the hash of the list of the chunks (Part.tree). */
export const imageDir = (tree: Digest): string => `${IMAGES}/${tree}`;
/** The directory of the kept chunks of an image. */
export const placeOf = (p: Named): string => imageDir(p.tree ?? p.digest);

export interface ContentOptions {
	/** The address of the page. */
	page: URL;
	/** Other places, asked first. */
	mirrors?: string[];
	/** Other places, asked after the site. */
	spare?: string[];
	fetch?: typeof fetch;
	caches?: Pick<CacheStorage, "open">;
	/** Default: PAUSES. */
	pauses?: number[];
	/** The root of the storage bucket. */
	root?: () => Promise<FileSystemDirectoryHandle>;
}

/** The longest time without a byte. */
const ANSWER_MS = 20_000;
/**
 * After this time without the kernel from the HTTP cache, the kept copy starts beside it (ms). A slow PC needs some hundred ms for the 16 MB, and
 * V8 keeps compiled code only for the copy of the HTTP cache: with the other one it compiles the kernel again at each visit.
 */
const CACHE_MS = 1000;

/** The pauses before all places are asked again (ms). A site can have a fault for a part of a minute. */
const PAUSES = [500, 1000, 2000, 4000, 8000];

/** An answer, and the way to end it. */
interface Answer {
	r: Response;
	stop: AbortController;
}

/** Loads that run, those that wait for a byte or for their next try, and since when nothing came (performance.now()). */
const line = { loads: 0, waits: 0, since: 0 };
/** For how long the page waits for the site and gets nothing, over all tries of a load. 0: it waits for nothing. */
export const silentMs = (): number => (line.loads && line.waits ? performance.now() - line.since : 0);
const heard = () => { line.since = performance.now(); };

async function waiting<T>(p: Promise<T>): Promise<T> {
	line.waits++;
	return p.finally(() => line.waits--);
}

/** End the pause as soon as the user asks for another try. */
export function waitForRetry(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		const end = () => {
			clearTimeout(timer);
			signal.removeEventListener("abort", end);
			resolve();
		}, timer = setTimeout(end, ms);
		signal.addEventListener("abort", end);
		if (signal.aborted) end();
	});
}

async function inTime<T>(p: Promise<T>, stop: AbortController, ms = ANSWER_MS): Promise<T> {
	let late: ReturnType<typeof setTimeout>;
	const silent = new Promise<never>((_, no) => {
		late = setTimeout(() => {
			const e = new CodedError("content-offline", `the response took more than ${ms} ms`);
			no(e);
			stop.abort(e);
		}, ms);
	});
	return waiting(Promise.race([p, silent])).finally(() => clearTimeout(late));
}

/** All bytes of an answer. More than `most` of them are not the file. */
async function bodyOf({ r, stop }: Answer, most = Infinity): Promise<ArrayBuffer> {
	const parts: Uint8Array<ArrayBuffer>[] = [], from = r.body?.getReader();
	let size = 0;
	for (;;) {
		const { value, done } = from ? await inTime(from.read(), stop) : { value: undefined, done: true };
		if (done) break;
		heard();
		parts.push(value!);
		size += value!.length;
		if (size > most) {
			stop.abort();
			throw new CodedError("content-damaged", `more than ${most} bytes`);
		}
	}
	const all = new Uint8Array(size);
	let at = 0;
	for (const p of parts) {
		all.set(p, at);
		at += p.length;
	}
	return all.buffer;
}


const digestIn = (url: string): Digest | null => /\/c\/([0-9a-f]{64})\/[^/]+$/.exec(url)?.[1] ?? null;

export class Content {
	readonly page: URL;
	readonly places: string[];
	#fetch: typeof fetch;
	#caches: Pick<CacheStorage, "open">;
	#root: () => Promise<FileSystemDirectoryHandle>;
	#pauses: number[];
	#again = new AbortController();

	constructor(o: ContentOptions) {
		this.page = o.page;
		const place = (m: string) => new URL(m, o.page).href.replace(/\/*$/, "/");
		this.places = [...(o.mirrors ?? []).map(place), o.page.href, ...(o.spare ?? []).map(place)];
		this.#fetch = o.fetch ?? ((...a) => fetch(...a));
		this.#caches = o.caches ?? caches;
		this.#pauses = o.pauses ?? PAUSES;
		this.#root = o.root ?? contentRoot;
	}

	/** Retry active part requests and end their pauses. */
	retry(): void {
		const before = this.#again;
		this.#again = new AbortController();
		before.abort(new CodedError("content-offline", "another try was requested"));
	}

	/** The name of a file in the cache. It does not depend on the place. */
	#key(d: Digest, file: string): string {
		// A part of a path in a name would be the place of another part.
		if (!isDigest(d) || !isFileName(file)) throw new CodedError("content-damaged", `the name ${file} in the part ${d}`);
		return new URL(contentPath(d, file), this.page).href;
	}

	/** The kept copy of a file. */
	async kept(d: Digest, file: string): Promise<Response | undefined> {
		return (await this.#caches.open(CACHE).catch(() => null))?.match(this.#key(d, file));
	}

	/** A file at the top of the site. Mirrors do not have it: only the site says what it publishes. */
	async top<T>(name: string): Promise<T> {
		const a = await this.#ask(new URL(name, this.page), { cache: "no-cache" });
		if (!a.r.ok) throw new CodedError("content-missing", `${name}: HTTP ${a.r.status}`);
		return JSON.parse(new TextDecoder().decode(await bodyOf(a))) as T;
	}

	/** Ask for a file. A place that sends nothing for some time, before or in its answer, is as one that is not there. */
	async #ask(url: URL, init?: RequestInit, ms = ANSWER_MS): Promise<Answer> {
		const stop = new AbortController(), signal = init?.signal ? AbortSignal.any([init.signal, stop.signal]) : stop.signal;
		return { stop, r: await inTime(this.#fetch(url, { ...init, signal }), stop, ms) };
	}

	/** Whether the site has this address now. */
	async there(path: string): Promise<boolean> {
		return this.#ask(new URL(path, this.page), { method: "HEAD", cache: "no-store" }).then(({ r }) => r.ok, () => false);
	}

	/** A file from one place. Its bytes are not checked here. */
	async #get(place: string, d: Digest, file: string, init?: RequestInit, ms = ANSWER_MS): Promise<Answer> {
		const path = contentPath(d, file), a = await this.#ask(new URL(path, place), init, ms), { r } = a;
		// Some hosts give a page of text for a file that is not there.
		if (r.ok && !/^text\/html/.test(r.headers.get("content-type") ?? "")) return a;
		void r.body?.cancel().catch(() => {});
		throw new CodedError("content-missing", `${path}: HTTP ${r.status}`);
	}

	/**
	 * Ask each place until `take` gets what it can use: a place without the
	 * file, or with wrong bytes, is passed over at once. After wrong bytes the
	 * site is asked one time more without the HTTP cache. When no place has it,
	 * all are asked again after pauses that grow, but not without internet.
	 * `once`: the caller has another way.
	 */
	async #from<T>(take: (place: string, init: RequestInit) => Promise<T>, once = false): Promise<T> {
		if (!line.waits) heard();
		line.loads++;
		try {
			for (let i = 0; ;) {
				const { signal } = this.#again;
				try {
					return await this.#round(take);
				} catch (e) {
					if (once) throw e;
					if (signal.aborted) continue;
					// A local site can answer even when the browser has no route to the internet.
					if (i >= this.#pauses.length || e instanceof TypeError && typeof navigator === "object" && navigator.onLine === false) throw e;
					await waiting(waitForRetry(this.#pauses[i++]!, signal));
				}
			}
		} finally {
			line.loads--;
		}
	}

	async #round<T>(take: (place: string, init: RequestInit) => Promise<T>): Promise<T> {
		let last: unknown, damaged: unknown = null;
		for (const place of this.places) try {
			return await take(place, { signal: this.#again.signal });
		} catch (e) {
			last = e;
			if (codeOf(e) === "content-damaged") damaged = e;
		}
		if (damaged) return take(this.page.href, { cache: "reload", signal: this.#again.signal });
		throw last;
	}

	async #keep(d: Digest, file: string, body: BodyInit, type: string): Promise<void> {
		const c = await this.#caches.open(CACHE);
		// A worker's script needs these headers from any source.
		await c.put(this.#key(d, file), new Response(body, { headers: {
			"content-type": type, "cross-origin-embedder-policy": "require-corp", "cross-origin-opener-policy": "same-origin", "cross-origin-resource-policy": "same-origin",
		} }));
	}

	/** A release by its name: the kept copy, or from the site. */
	async release(d: Digest): Promise<Release> {
		const have = await this.kept(d, "release.json");
		if (have) return parseRelease(await have.text());
		const b = await this.#from(async (place, init) => {
			const b = await bodyOf(await this.#get(place, d, "release.json", init));
			if (await digestOf(b) !== d) throw new CodedError("content-damaged", `release ${d}`);
			return b;
		}), r = parseRelease(new TextDecoder().decode(b));
		await this.#keep(d, "release.json", b, "application/json").catch(() => {});
		return r;
	}

	/**
	 * The HTTP cache can reuse compiled code. When the part is kept, ask that
	 * cache without sending a network request. If it is empty, use the kept
	 * bytes. If it is slow, the first good one of the two wins. The digest is
	 * compared before a module is returned.
	 */
	async wasm(p: Named): Promise<WebAssembly.Module> {
		const [file] = p.files as [string], r = await this.kept(p.digest, file);
		if (r) {
			const stop = new AbortController(), quick = this.#get(this.page.href, p.digest, file, { cache: "only-if-cached", mode: "same-origin", credentials: "omit", signal: stop.signal }).then((a) => this.#checked(p, a));
			quick.catch(() => {});
			let late: ReturnType<typeof setTimeout> | undefined;
			try {
				const first = await Promise.race([quick, new Promise<null>((go) => { late = setTimeout(go, CACHE_MS, null); })]).catch(() => null);
				if (first) return first;
				return await Promise.any([quick, this.#checked(p, { r, stop })]);
			} catch {
				// Neither local copy is usable. Try the published places.
			} finally {
				clearTimeout(late);
				stop.abort();
			}
		}
		return this.#from(async (place, init) => this.#checked(p, await this.#get(place, p.digest, file, { mode: "cors", credentials: "omit", ...init }), r ? file : undefined));
	}

	async #checked(p: Named, { r, stop }: Answer, replace?: string): Promise<WebAssembly.Module> {
		// V8 keeps compiled code only for a stream of the network.
		const typed = /^application\/wasm\b/.test(r.headers.get("content-type") ?? ""), copy = bodyOf({ r: typed ? r.clone() : r, stop }, p.bytes);
		const module = typed ? WebAssembly.compileStreaming(r) : copy.then((b) => WebAssembly.compile(b));
		module.catch(() => {});
		const bytes = await copy;
		if (await digestOf(bytes) !== p.digest) throw new CodedError("content-damaged", `${p.role} ${p.digest}`);
		const compiled = await module;
		if (replace) await this.#keep(p.digest, replace, bytes, "application/wasm").catch(() => {});
		return compiled;
	}

	/** The bytes of one small file of a part whose hash is right. The part is kept, if there is space. */
	async bytes(p: Named, file: string): Promise<ArrayBuffer> {
		const have = await this.kept(p.digest, file);
		if (have) return have.arrayBuffer();
		const files = await this.#load(p), b = files.find(([f]) => f === file)?.[1];
		if (!b) throw new CodedError("content-missing", `${p.role} ${p.digest} has no ${file}`);
		await this.#store(p, files).catch(() => {});
		return b;
	}

	/** Whether a place has the first file of a part now. */
	async reachable(p: Named): Promise<boolean> {
		return this.#from((place) => this.#get(place, p.digest, p.files[0]!, { method: "HEAD" }), true).then(() => true, () => false);
	}

	/** Whether the kept files of a part have the right bytes. It reads all of them, so not while a machine starts. */
	async sound(p: Named): Promise<boolean> {
		return this.#readPart(p, async (file) => {
			const r = await this.kept(p.digest, file);
			return r ? { r, stop: new AbortController() } : undefined;
		}).then(() => true, () => false);
	}

	/** Whether all files of a part (not the image) are kept. */
	async has(p: Named): Promise<boolean> {
		for (const f of p.files) if (!(await this.kept(p.digest, f))) return false;
		return true;
	}

	/** Keep a part. The hash is compared first: a file with wrong bytes is not kept, and the caller hears of it. */
	async keep(p: Named, compare = false): Promise<void> {
		if (!(await (compare ? this.sound(p) : this.has(p)))) await this.#store(p, await this.#load(p));
	}

	/** All files of a part, from one place. */
	#load(p: Named): Promise<[string, ArrayBuffer][]> {
		return this.#from((place, init) => this.#readPart(p, (f) => this.#get(place, p.digest, f, { cache: "force-cache", ...init })));
	}

	async #readPart(p: Named, get: (f: string) => Promise<Answer | undefined>): Promise<[string, ArrayBuffer][]> {
		const files: [string, ArrayBuffer][] = [];
		let left = p.bytes;
		for (const f of p.files) {
			const a = await get(f);
			if (!a) throw new CodedError("content-missing", `${p.role} ${p.digest} has no ${f}`);
			const b = await bodyOf(a, left);
			files.push([f, b]);
			left -= b.byteLength;
		}
		if (left || await partDigest(files) !== p.digest) throw new CodedError("content-damaged", `${p.role} ${p.digest}`);
		return files;
	}
	/** The type comes from the name: a mirror can send the right bytes with a type that no browser runs. */
	async #store(p: Named, files: [string, ArrayBuffer][]): Promise<void> {
		for (const [f, b] of files) await this.#keep(p.digest, f, b, f.endsWith(".wasm") ? "application/wasm" : f.endsWith(".js") ? "text/javascript" : "application/octet-stream");
	}

	/** Nothing is removed while `work` runs. */
	hold<T>(work: () => Promise<T>): Promise<T> {
		return navigator.locks.request(LOCK, { mode: "shared" }, work) as Promise<T>;
	}

	/** Keep unclaimed setup parts until the page releases them or the tab closes. */
	async holdOpen(parts: Digest[]): Promise<() => Promise<void>> {
		// Register the names between sweeps. The browser releases this lock if the tab dies.
		return this.hold(async () => {
			const held = Promise.withResolvers<void>(), end = Promise.withResolvers<void>();
			const name = SETUP + [...new Set(parts)].join(" ");
			const released = navigator.locks.request(name, { mode: "shared" }, () => {
				held.resolve();
				return end.promise;
			}).catch(held.reject);
			await held.promise;
			return async () => { end.resolve(); await released; };
		});
	}

	/**
	 * Remove each copy that nobody names. `names` gives the names of all
	 * releases and parts of all machines and of the page. It is asked when no
	 * other tab can take a part into use; while one does, nothing is
	 * removed, and the result is null.
	 */
	async collect(names: () => Promise<ReadonlySet<Digest>>): Promise<Digest[] | null> {
		return navigator.locks.request(LOCK, { ifAvailable: true }, async (l) => {
			if (!l) return null;
			// A setup may hand its parts to a machine while we read the records.
			const { held } = await navigator.locks.query();
			if (!held) return null;
			const needed = new Set(await names());
			for (const { name } of held) {
				if (name?.startsWith(SETUP)) for (const d of name.slice(SETUP.length).split(" ")) needed.add(d);
			}
			return this.#collect(needed);
		});
	}

	async #collect(needed: ReadonlySet<Digest>): Promise<Digest[]> {
		const gone = new Set<Digest>(), c = await this.#caches.open(CACHE);
		for (const k of await c.keys()) {
			const d = digestIn(k.url);
			if (d && needed.has(d)) continue;
			await c.delete(k);
			if (d) gone.add(d);
		}
		const dir = await (await this.#root()).getDirectoryHandle(IMAGES, { create: true });
		for await (const d of (dir as unknown as { keys(): AsyncIterable<string> }).keys()) {
			if (needed.has(d)) continue;
			// A store that is open stays: its machine runs in another tab.
			await dir.removeEntry(d, { recursive: true }).then(() => gone.add(d), () => {});
		}
		return [...gone];
	}
}

/**
 * The name of a part: the hash of its file, or of the pieces in their order.
 * A part with several different files has the hash of the list of their hashes.
 */
export async function partDigest(files: [string, ArrayBuffer][]): Promise<Digest> {
	if (files.length === 1) return digestOf(files[0]![1]);
	if (isPiece(files[0]![0])) {
		const all = new Uint8Array(files.reduce((n, [, b]) => n + b.byteLength, 0));
		let at = 0;
		for (const [, b] of files) {
			all.set(new Uint8Array(b), at);
			at += b.byteLength;
		}
		return digestOf(all);
	}
	const lines = await Promise.all(files.map(async ([f, b]) => `${await digestOf(b)}  ${f}\n`));
	return digestOf(new TextEncoder().encode(lines.sort().join("")));
}
