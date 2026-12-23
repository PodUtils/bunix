// SPDX-License-Identifier: 0BSD
// Stand-ins for the browser, so that the parts of the page run in Node.

import { PROTOCOL } from "../../../mem/src/protocol.ts";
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
			// As in the browser: the new content is there when the file closes, and the stream has write() and close() of its own.
			createWritable: async () => {
				const parts: Uint8Array[] = [], out = new WritableStream<string | Uint8Array | ArrayBuffer>({
					write: (b) => void parts.push(typeof b === "string" ? new TextEncoder().encode(b) : new Uint8Array(b instanceof ArrayBuffer ? b : b.slice())),
					close: () => void this.files.set(name, new Uint8Array(Buffer.concat(parts))),
				});
				const with_ = async (fn: (w: WritableStreamDefaultWriter<string | Uint8Array | ArrayBuffer>) => Promise<void>) => {
					const w = out.getWriter();
					await fn(w).finally(() => w.releaseLock());
				};
				return Object.assign(out, { write: (b: string | Uint8Array) => with_((w) => w.write(b)), close: () => with_((w) => w.close()) });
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
			await settle(0.5);
		}
	}
}

/** Let all work that is ready go on. Hashes and wasm files take some real time in other threads. */
export const settle = async (ms = 25): Promise<void> => {
	for (const end = performance.now() + ms; performance.now() < end;) await new Promise((r) => setImmediate(r));
};

/** Wait for something that work in other threads brings, at most 5 s. */
export async function until(fn: () => boolean): Promise<void> {
	for (const end = performance.now() + 5000; !fn() && performance.now() < end;) await settle(5);
}

export const AGENT: GuestAgent = { path: "/guest", version: 2, limits: { serve: 0, ready: 10, checkpoint: 10, suspend: 10, resume: 10, identity: 10, stop: 10 } };

/** An empty module with the word in a section that no engine reads. */
export function wasm(word: string): Uint8Array<ArrayBuffer> {
	const w = new TextEncoder().encode(word);
	return new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 0, w.length + 1, 0, ...w]);
}

/** A release whose parts have small real bytes. The result also has the files of the site. */
export async function release(words: Partial<Record<Role | "pack2", string>> = {}, change: (s: System) => void = () => {}): Promise<{ release: Release; name: Digest; files: Map<string, Uint8Array<ArrayBuffer>> }> {
	const files = new Map<string, Uint8Array<ArrayBuffer>>(), parts: Release["parts"] = {};
	const add = async (role: Role, word: string, file: string, abi?: string) => {
		const b = file.endsWith(".wasm") ? wasm(word) : new TextEncoder().encode(word), d = await digestOf(b);
		parts[d] = { role, need: "prompt", bytes: b.length, files: [file], ...(abi ? { abi } : {}) };
		files.set(contentPath(d, file), b);
		return d;
	};
	const w = { kernel: "kernel 1", image: "image 1", runtime: "runtime 1", pack: "pack 1", ...words };
	const system: System = {
		title: "Test", family: "linux", guest: { cpu: "aarch64", page: 4096 }, kernel: await add("kernel", w.kernel, "unkernel.wasm"), variant: { width: 32, smp: false },
		image: await add("image", w.image, "1024k-0000"), golden: w.golden ? await add("golden", w.golden, "1024k-0000") : null,
		packs: [await add("pack", w.pack, "a.wasm", "abi"), ...(w.pack2 ? [await add("pack", w.pack2, "b.wasm", "abi")] : [])],
		runtime: await add("runtime", w.runtime, "codec.wasm"), protocol: PROTOCOL, restoreAbi: "r1", packAbi: "abi", disks: ["base", "changes"], abilities: ["save", "save-stopped", "memory"],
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
