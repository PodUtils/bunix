// SPDX-License-Identifier: 0BSD
// The content of releases in the browser. Each part is known by its SHA-256.
// A kept copy is good for each release that names it, whatever the address
// was, and it goes away only when no machine and no page needs it.
//
// The small and the wasm files are in the Cache API. The image is in the
// chunk store of mem/, in a directory with its hash as the name.

import { CodedError } from "../../mem/src/codes.ts";
import { storageRoot } from "../../mem/src/files.ts";
import { contentPath, digestOf, isPiece, parseRelease, type Digest, type Named, type Release } from "./release.ts";

export const CACHE = "bunix-content";
export const BUCKET = "web-disk";
/** The chunk stores of the images, in the bucket: under the hash of the list of the chunks (Part.tree). */
export const imageDir = (tree: Digest): string => `c/${tree}`;

export interface ContentOptions {
	/** The address of the page. */
	page: URL;
	/** Other places, asked first. */
	mirrors?: string[];
	fetch?: typeof fetch;
	caches?: Pick<CacheStorage, "open">;
	/** The root of the storage bucket. */
	root?: () => Promise<FileSystemDirectoryHandle>;
}

const digestIn = (url: string): Digest | null => /\/c\/([0-9a-f]{64})\/[^/]+$/.exec(url)?.[1] ?? null;

export class Content {
	readonly page: URL;
	readonly places: string[];
	#fetch: typeof fetch;
	#caches: Pick<CacheStorage, "open">;
	#root: () => Promise<FileSystemDirectoryHandle>;

	constructor(o: ContentOptions) {
		this.page = o.page;
		this.places = [...(o.mirrors ?? []).map((m) => new URL(m, o.page).href.replace(/\/*$/, "/")), o.page.href];
		this.#fetch = o.fetch ?? ((...a) => fetch(...a));
		this.#caches = o.caches ?? caches;
		this.#root = o.root ?? (async () => await storageRoot(BUCKET) as unknown as FileSystemDirectoryHandle);
	}

	/** The name of a file in the cache. It does not depend on the place. */
	#key(d: Digest, file: string): string {
		return new URL(contentPath(d, file), this.page).href;
	}

	/** The kept copy of a file. */
	async kept(d: Digest, file: string): Promise<Response | undefined> {
		return (await this.#caches.open(CACHE).catch(() => null))?.match(this.#key(d, file));
	}

	/** Ask each place for a file. Its bytes are not checked here. */
	async #get(d: Digest, file: string, init?: RequestInit): Promise<Response> {
		let last: unknown;
		for (const place of this.places) {
			try {
				const r = await this.#fetch(new URL(contentPath(d, file), place), init);
				if (r.ok && !/^text\/html/.test(r.headers.get("content-type") ?? "")) return r;
				void r.body?.cancel().catch(() => {});
				last = new CodedError("content-missing", `${contentPath(d, file)}: HTTP ${r.status}`);
			} catch (e) {
				last = e;
			}
		}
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
		const text = await (await this.#get(d, "release.json")).text();
		if (await digestOf(new TextEncoder().encode(text)) !== d) throw new CodedError("content-damaged", `release ${d}`);
		const r = parseRelease(text);
		await this.#keep(d, "release.json", text, "application/json").catch(() => {});
		return r;
	}

	/**
	 * Compile a wasm file. It comes from the network or the HTTP cache if it
	 * can, because V8 keeps compiled code only for such a file. The kept copy
	 * is for a start without internet after the HTTP cache dropped the file.
	 * The module is used only when the bytes have the hash of the part. After
	 * wrong bytes, the site is asked one time without the HTTP cache.
	 */
	async wasm(p: Named): Promise<WebAssembly.Module> {
		const [file] = p.files as [string], cors: RequestInit = { mode: "cors", credentials: "omit" };
		try {
			return await this.#checked(p, await this.#get(p.digest, file, cors)).catch(async (e) => {
				if (!(e instanceof CodedError)) throw e;
				return this.#checked(p, await this.#get(p.digest, file, { ...cors, cache: "reload" }));
			});
		} catch (e) {
			const r = await this.kept(p.digest, file);
			if (!r) throw e;
			return this.#checked(p, r);
		}
	}

	async #checked(p: Named, r: Response): Promise<WebAssembly.Module> {
		const copy = r.clone().arrayBuffer(), typed = /^application\/wasm\b/.test(r.headers.get("content-type") ?? "");
		const module = typed ? WebAssembly.compileStreaming(r) : copy.then((b) => WebAssembly.compile(b));
		module.catch(() => {});
		if (await digestOf(await copy) !== p.digest) throw new CodedError("content-damaged", `${p.role} ${p.digest}`);
		return module;
	}

	/** The bytes of one small file: the kept copy, or from the site. */
	async bytes(p: Named, file: string): Promise<ArrayBuffer> {
		return (await this.kept(p.digest, file) ?? await this.#get(p.digest, file)).arrayBuffer();
	}

	/** Whether a part is here or can be fetched now. */
	async reachable(p: Named): Promise<boolean> {
		if (p.role !== "image" && await this.has(p)) return true;
		return this.#get(p.digest, p.files[0]!, { method: "HEAD" }).then(() => true, () => false);
	}

	/** Whether all files of a part (not the image) are kept. */
	async has(p: Named): Promise<boolean> {
		for (const f of p.files) if (!(await this.kept(p.digest, f))) return false;
		return true;
	}

	/** Keep a part. The hash is compared first: a file with wrong bytes is not kept, and the caller hears of it. */
	async keep(p: Named): Promise<void> {
		if (await this.has(p)) return;
		const files: [string, ArrayBuffer, string][] = [];
		for (const f of p.files) {
			const r = await this.#get(p.digest, f, { cache: "force-cache" });
			files.push([f, await r.arrayBuffer(), r.headers.get("content-type") ?? "application/octet-stream"]);
		}
		if (await partDigest(files.map(([f, b]) => [f, b])) !== p.digest) throw new CodedError("content-damaged", `${p.role} ${p.digest}`);
		for (const [f, b, type] of files) await this.#keep(p.digest, f, b, type);
	}

	/**
	 * Remove each copy that nobody names: `needed` has the names of all
	 * releases and parts of all machines and of the page.
	 */
	async collect(needed: ReadonlySet<Digest>): Promise<Digest[]> {
		const gone = new Set<Digest>(), c = await this.#caches.open(CACHE);
		for (const k of await c.keys()) {
			const d = digestIn(k.url);
			if (d && needed.has(d)) continue;
			await c.delete(k);
			if (d) gone.add(d);
		}
		const dir = await (await this.#root()).getDirectoryHandle("c", { create: true });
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
	if (files.length === 1 || isPiece(files[0]![0])) {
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
