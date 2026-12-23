// SPDX-License-Identifier: 0BSD
// Stand-ins for the browser, so that the parts of the page run in Node.

import type { Host } from "../../src/host.ts";
import { contentPath, digestOf, type Digest, type GuestAgent, type Release, type Role, type System } from "../../src/release.ts";

const gone = (name: string) => Object.assign(new Error(name), { name: "NotFoundError" });

/** A directory of the origin private file system, in memory. */
export class MemDir {
	readonly kind = "directory";
	readonly dirs = new Map<string, MemDir>();
	readonly files = new Map<string, Uint8Array<ArrayBuffer>>();

	async getDirectoryHandle(name: string, o: { create?: boolean } = {}): Promise<MemDir> {
		let d = this.dirs.get(name);
		if (!d && !o.create) throw gone(name);
		if (!d) this.dirs.set(name, d = new MemDir());
		return d;
	}

	async getFileHandle(name: string, o: { create?: boolean } = {}): Promise<object> {
		if (!this.files.has(name)) {
			if (!o.create) throw gone(name);
			this.files.set(name, new Uint8Array(0));
		}
		return {
			kind: "file", name,
			getFile: async () => new Blob([this.files.get(name)!]),
			// As in the browser: the new content is there when the file closes.
			createWritable: async () => {
				const parts: Uint8Array[] = [];
				return new WritableStream({
					write: (b: string | Uint8Array) => void parts.push(typeof b === "string" ? new TextEncoder().encode(b) : b.slice()),
					close: () => void this.files.set(name, new Uint8Array(Buffer.concat(parts))),
				}) as WritableStream & { write?: unknown };
			},
		};
	}

	async removeEntry(name: string, o: { recursive?: boolean } = {}): Promise<void> {
		if (!this.files.delete(name) && !(o.recursive ? this.dirs.delete(name) : false)) throw gone(name);
	}

	async *keys(): AsyncIterable<string> {
		yield* [...this.dirs.keys(), ...this.files.keys()];
	}
}

/** createWritable() of the browser has write() and close() on the stream itself. */
const plain = MemDir.prototype.getFileHandle;
MemDir.prototype.getFileHandle = async function (this: MemDir, ...a) {
	const h = await plain.apply(this, a) as { createWritable(): Promise<WritableStream> };
	const make = h.createWritable;
	h.createWritable = async () => {
		const s = await make(), direct = { w: null as WritableStreamDefaultWriter | null };
		const w = () => direct.w ??= s.getWriter();
		return Object.assign(s, { write: (b: unknown) => w().write(b), close: () => (direct.w ? direct.w.close() : WritableStream.prototype.close.call(s)), abort: async () => {} });
	};
	return h;
};

export const asRoot = (d: MemDir) => async () => d as unknown as FileSystemDirectoryHandle;

/** The Cache API, in memory. */
export class MemCaches {
	readonly all = new Map<string, Map<string, Response>>();
	async open(name: string): Promise<Cache> {
		const m = this.all.get(name) ?? this.all.set(name, new Map()).get(name)!;
		return {
			match: async (u: string) => m.get(u)?.clone(),
			put: async (u: string, r: Response) => void m.set(u, r),
			keys: async () => [...m.keys()].map((url) => ({ url })),
			delete: async (r: { url: string }) => m.delete(r.url),
		} as unknown as Cache;
	}
}

/** A clock that goes only when the test says so. */
export class FakeHost implements Host {
	time = 1_000_000;
	hidden = false;
	#watch = new Set<() => void>();
	#timers = new Set<{ ms: number; next: number; fn: () => void }>();
	readonly view: Host["view"];
	constructor() {
		const me = this;
		this.view = { get hidden() { return me.hidden; }, onChange: (fn) => (this.#watch.add(fn), () => void this.#watch.delete(fn)) };
	}
	makeWorker(): Worker {
		return { postMessage() {}, terminate() {} } as unknown as Worker;
	}
	now(): number {
		return this.time;
	}
	every(ms: number, fn: () => void): () => void {
		const t = { ms, next: this.time + ms, fn };
		this.#timers.add(t);
		return () => void this.#timers.delete(t);
	}
	show(yes: boolean): void {
		this.hidden = !yes;
		for (const f of this.#watch) f();
	}
	async pass(ms: number): Promise<void> {
		for (const end = this.time + ms; this.time < end;) {
			this.time = Math.min(end, this.time + 1000);
			for (const t of [...this.#timers]) if (t.next <= this.time) {
				t.next = this.time + t.ms;
				t.fn();
			}
			await settle();
		}
	}
}

/** Let all promises that are ready go on. */
export const settle = async (): Promise<void> => {
	for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
};

export const AGENT: GuestAgent = { path: "/guest", version: 3, limits: { ready: 10, checkpoint: 10, suspend: 10, resume: 10, identity: 10, stop: 10 } };

/** A release whose parts have small real bytes. The result also has the files of the site. */
export async function release(words: Partial<Record<Role | "pack2", string>> = {}, change: (s: System) => void = () => {}): Promise<{ release: Release; name: Digest; files: Map<string, Uint8Array<ArrayBuffer>> }> {
	const files = new Map<string, Uint8Array<ArrayBuffer>>(), parts: Release["parts"] = {};
	const add = async (role: Role, word: string, file: string, abi?: string) => {
		const b = new TextEncoder().encode(word), d = await digestOf(b);
		parts[d] = { role, need: "prompt", bytes: b.length, files: [file], ...(abi ? { abi } : {}) };
		files.set(contentPath(d, file), b);
		return d;
	};
	const w = { kernel: "kernel 1", image: "image 1", runtime: "runtime 1", pack: "pack 1", ...words };
	const system: System = {
		title: "Test", family: "linux", guest: { cpu: "aarch64", page: 4096 }, kernel: await add("kernel", w.kernel, "unkernel.wasm"), variant: { width: 32, smp: false },
		image: await add("image", w.image, "1024k-0000"), golden: w.golden ? await add("golden", w.golden, "1024k-0000") : null,
		packs: [await add("pack", w.pack, "a.wasm", "abi"), ...(w.pack2 ? [await add("pack", w.pack2, "b.wasm", "abi")] : [])],
		runtime: await add("runtime", w.runtime, "codec.wasm"), protocol: 1, restoreAbi: "r1", packAbi: "abi", disks: ["base", "changes"], abilities: ["save", "save-stopped", "memory"],
		agent: AGENT, cmdline: "", cpus: 1, memoryMiB: 384, diskGiB: 32, firstBytes: 1,
	};
	change(system);
	const r: Release = { format: 1, title: w.kernel, system: "test", systems: { test: system }, parts }, text = new TextEncoder().encode(JSON.stringify(r)), name = await digestOf(text);
	files.set(contentPath(name, "release.json"), text);
	return { release: r, name, files };
}

/** A fetch() for these files under http://site/. `sent` has the paths. */
export function site(files: Map<string, Uint8Array<ArrayBuffer>>, sent: string[] = []): typeof fetch {
	return async (u) => {
		const { origin, pathname } = new URL(String(u)), b = origin === "http://site" ? files.get(pathname.slice(1)) : undefined;
		sent.push(String(u));
		return b ? new Response(b, { headers: { "content-type": pathname.endsWith(".wasm") ? "application/wasm" : "application/octet-stream" } }) : new Response("", { status: 404 });
	};
}
