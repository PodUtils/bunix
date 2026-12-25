// SPDX-License-Identifier: 0BSD
// Collect Linux writes until the browser can put the complete file in place.
// A failed body stays at its path so a later rename cannot publish it.

import { FsError } from "unkernel-sdk/core/fs.ts";
import { fileStamp, staleFile } from "./share/pc-conflict.ts";

const PART = 262144;
const MOST = 32, STAY = 4;
const PAUSE_MS = 2000, PAUSE_TIMES = 20;
const ANEW_MS = 30_000;
export const MOST_GONE = 16 << 20;

type Handle = Pick<FileSystemFileHandle, "getFile" | "createWritable">;

export class Body {
	size = 0;
	mtime = Date.now();
	users = 0;
	failed: unknown = null;
	#handle: Handle;
	#base: Blob | null = null;
	#seen: string | null = null;
	#keep = true;
	#parts = new Map<number, Uint8Array<ArrayBuffer>>();
	#sent = new Set<number>();
	#w: FileSystemWritableFileStream | null = null;
	writing = false;
	#changed = false;
	#gone = false;
	#queue: Promise<unknown> = Promise.resolve();
	#timer: ReturnType<typeof setTimeout> | null = null;
	#tookMs = 0;
	#onFail: (e: unknown) => void;
	#preserve?: (file: File) => Promise<void>;

	private constructor(handle: Handle, onFail: (e: unknown) => void, preserve?: (file: File) => Promise<void>) {
		this.#handle = handle;
		this.#onFail = onFail;
		this.#preserve = preserve;
	}

	static async open(handle: Handle, onFail: (e: unknown) => void, made = false, preserve?: (file: File) => Promise<void>): Promise<Body> {
		const b = new Body(handle, onFail, preserve);
		if (made) return b;
		b.#take(await handle.getFile());
		b.size = b.#base!.size;
		return b;
	}

	static lost(why: unknown): Body {
		const b = new Body(null as unknown as Handle, () => {});
		b.failed = why;
		return b;
	}

	#take(f: File): void {
		this.#base = f;
		this.#seen = fileStamp(f);
		this.mtime = f.lastModified;
	}

	async #look(): Promise<void> {
		const f = await this.#handle.getFile().catch(() => null);
		if (f?.size === this.size) this.#take(f);
		else this.#seen = null;
	}

	get seen(): string | null {
		return this.#seen;
	}

	get dirty(): boolean {
		return this.#changed;
	}

	#serial<T>(fn: () => Promise<T>): Promise<T> {
		const p = this.#queue.then(async () => {
			if (this.failed) throw this.failed;
			if (this.#seen === null && !this.#gone) {
				const f = await this.#handle.getFile();
				if (f.size !== this.size) throw await this.#fail(staleFile());
				this.#take(f);
			}
			return fn();
		});
		this.#queue = p.catch(() => {});
		return p;
	}

	#touch(): void {
		this.mtime = Date.now();
		if (this.#gone) return;
		this.#changed = true;
		this.#timer ??= setTimeout(() => void this.commit().catch(() => {}), Math.max(this.#keep ? PAUSE_MS : ANEW_MS, PAUSE_TIMES * this.#tookMs));
	}

	async #old(from: number, to: number): Promise<Uint8Array> {
		return new Uint8Array(await this.#base!.slice(from, to).arrayBuffer());
	}

	async #part(i: number, whole: boolean): Promise<Uint8Array<ArrayBuffer>> {
		const have = this.#parts.get(i);
		if (have) return have;
		if (this.#sent.has(i) && !whole) await this.#place();
		const p = new Uint8Array(PART), from = i * PART;
		if (!whole && this.#base && from < this.#base.size) p.set(await this.#old(from, from + PART));
		this.#parts.set(i, p);
		return p;
	}

	async #read(at: number, n: number): Promise<Uint8Array<ArrayBuffer>> {
		const end = Math.min(at + n, this.size);
		if (end <= at) return new Uint8Array(0);
		const out = new Uint8Array(end - at);
		for (let i = Math.floor(at / PART); i * PART < end; i++) {
			if (this.#sent.has(i) && !this.#parts.has(i)) await this.#place();
			const from = Math.max(at, i * PART), to = Math.min(end, (i + 1) * PART), part = this.#parts.get(i);
			if (part) out.set(part.subarray(from - i * PART, to - i * PART), from - at);
			else if (this.#base && from < this.#base.size) out.set(await this.#old(from, to), from - at);
		}
		return out;
	}

	read(at: number, n: number): Promise<Uint8Array> {
		return this.#serial(() => this.#read(at, n));
	}

	write(at: number, data: Uint8Array): Promise<number> {
		const b = data.slice();
		return this.#serial(async () => {
			if (this.#gone && at + b.length > MOST_GONE) throw new FsError("ENOSPC", "a removed file has its content in the memory of the page");
			for (let done = 0; done < b.length;) {
				const i = Math.floor((at + done) / PART), from = at + done - i * PART, n = Math.min(PART - from, b.length - done);
				(await this.#part(i, n === PART || i * PART >= this.size && !from)).set(b.subarray(done, done + n), from);
				done += n;
				this.size = Math.max(this.size, at + done);
			}
			this.#touch();
			if (!this.#gone && this.#parts.size > MOST) await this.#send(STAY);
			return b.length;
		});
	}

	truncate(size: number): Promise<void> {
		return this.#serial(async () => {
			if (size === this.size && (size !== 0 || !this.#keep)) return;
			if (this.#gone && size > MOST_GONE) throw new FsError("ENOSPC", "a removed file has its content in the memory of the page");
			if (size === 0) {
				this.#stop();
				await this.#drop();
				this.#base = null;
				this.#keep = false;
			} else if (size < this.size) {
				const i = Math.floor(size / PART);
				if (size % PART) (await this.#part(i, false)).fill(0, size % PART);
				for (const k of this.#parts.keys()) if (k * PART >= size) this.#parts.delete(k);
				for (const k of this.#sent) if (k * PART >= size) this.#sent.delete(k);
				if (this.#w) await this.#step(() => this.#w!.truncate(size));
				if (this.#base && this.#base.size > size) this.#base = this.#base.slice(0, size);
			}
			this.size = size;
			this.#touch();
		});
	}

	async #drop(): Promise<void> {
		this.#parts.clear();
		this.#sent.clear();
		await this.#abort();
	}

	async #abort(): Promise<void> {
		const w = this.#w;
		this.#w = null;
		await w?.abort().catch(() => {});
		this.writing = false;
	}

	async #same(): Promise<void> {
		const file = await this.#handle.getFile(), stamp = fileStamp(file);
		if (this.#seen === stamp) return;
		// A partial edit depends on the old bytes. Only a complete rewrite can proceed.
		if (this.#keep || !this.#preserve) throw staleFile();
		await this.#preserve(file);
		if (fileStamp(await this.#handle.getFile()) !== stamp) throw staleFile();
		this.#seen = stamp;
	}

	async #step(fn: () => Promise<unknown>): Promise<void> {
		try {
			await fn();
		} catch (e) {
			throw await this.#fail(e);
		}
	}

	async #send(stay: number): Promise<void> {
		const list = [...this.#parts.keys()];
		await this.#step(async () => {
			if (!this.#w) {
				await this.#same();
				this.writing = true;
				this.#w = await this.#handle.createWritable({ keepExistingData: this.#keep });
				if (this.#keep && this.#base) await this.#w.truncate(this.#base.size);
			}
			for (const i of list.slice(0, Math.max(0, list.length - stay))) {
				const p = this.#parts.get(i)!, n = Math.min(PART, this.size - i * PART);
				if (n > 0) await this.#w.write({ type: "write", position: i * PART, data: p.subarray(0, n) });
				this.#parts.delete(i);
				this.#sent.add(i);
			}
		});
	}

	async #fail(e: unknown): Promise<unknown> {
		this.failed = e;
		this.#changed = false;
		this.#stop();
		await this.#drop();
		this.#onFail(e);
		return e;
	}

	#stop(): void {
		if (this.#timer) clearTimeout(this.#timer);
		this.#timer = null;
	}

	async #place(): Promise<void> {
		const t0 = performance.now();
		await this.#send(0);
		await this.#step(async () => {
			await this.#w!.truncate(this.size);
			await this.#same();
			await this.#w!.close();
		});
		this.#w = null;
		this.writing = false;
		this.#sent.clear();
		this.#keep = true;
		this.#changed = false;
		await this.#look();
		this.#tookMs = performance.now() - t0;
	}

	commit(): Promise<void> {
		return this.#serial(async () => {
			this.#stop();
			if (this.#changed && !this.#gone) await this.#place();
		});
	}

	move(go: () => Promise<Handle>): Promise<void> {
		return this.#serial(async () => {
			this.#stop();
			if (this.#changed) await this.#place();
			else await this.#same();
			this.#handle = await go();
			await this.#look();
		});
	}

	leave(keep: boolean, go: () => Promise<void>): Promise<void> {
		return this.#serial(async () => {
			if (keep) {
				if (this.size > MOST_GONE) throw new FsError("EBUSY", "a program has this large file open");
				if (this.#sent.size) await this.#place();
				if (this.#base) this.#base = new Blob([await this.#old(0, this.#base.size) as Uint8Array<ArrayBuffer>]);
			}
			await this.#abort();
			await go();
			this.#gone = true;
			this.#changed = false;
			this.#stop();
		});
	}

	async stop(why: unknown): Promise<void> {
		this.failed ??= why;
		this.#changed = false;
		this.#stop();
		await this.#queue;
		await this.#drop();
	}
}
