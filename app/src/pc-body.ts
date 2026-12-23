// SPDX-License-Identifier: 0BSD
// The content of a file of the PC while Linux writes to it. The browser has
// no write in place: a writer collects the new content beside the file, and
// its close() puts all of it in place at once. Until then nobody can read
// what the writer has. So new parts stay in memory until there are many, and
// the file is put in place at a close, at an fsync, and some seconds after a
// write.
//
// If that fails, the PC has the old file, and the new content is lost. The
// Body then stays as a mark at its path: no read, no fsync and no rename of
// it works, until a program removes the file or writes it anew. So a file
// that was not saved never takes the place of a good one.
//
// Each step that changes the file on the PC first compares it with the one
// that Linux saw last (#seen). The browser has no step that compares and
// replaces at once, so a change of the PC in the last moment is not seen.

import { FsError } from "unkernel-sdk/core/fs.ts";

const PART = 262144;
/** Parts to have in memory before they go to the writer. The last ones stay: a program that appends needs them again. */
const MOST = 32, STAY = 4;
/** Put the file in place this long after a write, and at least this many times the time that it takes. */
const PAUSE_MS = 2000, PAUSE_TIMES = 20;
/** A program that cut the file to nothing writes it anew. Until it is done the PC keeps the old file, but not longer than this. */
const ANEW_MS = 30_000;
/** Bytes of a removed file that programs still have open. */
export const MOST_GONE = 16 << 20;

type Handle = Pick<FileSystemFileHandle, "getFile" | "createWritable">;

const stampOf = (f: File): string => `${f.size} ${f.lastModified}`;
const changed = () => new FsError("ESTALE", "another program of the PC changed the file");

export class Body {
	size = 0;
	mtime = Date.now();
	/** Files of the guest that are open on it and can write. */
	users = 0;
	/** Why the content could not be put in place. */
	failed: unknown = null;
	#handle: Handle;
	/** The content that the PC has, and how its file looked then. */
	#base: Blob | null = null;
	/** Null: the content is in place, but the browser could not look at the file after it. */
	#seen: string | null = null;
	/** The writer starts with the old content of the file. */
	#keep = true;
	#parts = new Map<number, Uint8Array<ArrayBuffer>>();
	/** Parts that only the writer has. */
	#sent = new Set<number>();
	#w: FileSystemWritableFileStream | null = null;
	/** The browser has its own file beside this one now. */
	writing = false;
	#changed = false;
	/** The file was removed. The content is only here, for the programs that have it open. */
	#gone = false;
	#queue: Promise<unknown> = Promise.resolve();
	#timer: ReturnType<typeof setTimeout> | null = null;
	#tookMs = 0;
	#onFail: (e: unknown) => void;

	private constructor(handle: Handle, onFail: (e: unknown) => void) {
		this.#handle = handle;
		this.#onFail = onFail;
	}

	/** `made`: the file was made now. It is there, so the first look at it can wait for the next request, which finds a file that the PC made at the same time. */
	static async open(handle: Handle, onFail: (e: unknown) => void, made = false): Promise<Body> {
		const b = new Body(handle, onFail);
		if (made) return b;
		b.#take(await handle.getFile());
		b.size = b.#base!.size;
		return b;
	}

	/** Only the mark of a file that was not saved. */
	static lost(why: unknown): Body {
		const b = new Body(null as unknown as Handle, () => {});
		b.failed = why;
		return b;
	}

	#take(f: File): void {
		this.#base = f;
		this.#seen = stampOf(f);
		this.mtime = f.lastModified;
	}

	/** After a step that changed the file on the PC. That step is done, so a failure here is none of it. */
	async #look(): Promise<void> {
		const f = await this.#handle.getFile().catch(() => null);
		if (f?.size === this.size) this.#take(f);
		else this.#seen = null;
	}

	/** How the file of the PC looked when Linux saw it last. */
	get seen(): string | null {
		return this.#seen;
	}

	/** There is something that the PC does not have yet. */
	get dirty(): boolean {
		return this.#changed;
	}

	/** One request after the other. After a failure none works. */
	#serial<T>(fn: () => Promise<T>): Promise<T> {
		const p = this.#queue.then(async () => {
			if (this.failed) throw this.failed;
			if (this.#seen === null && !this.#gone) {
				const f = await this.#handle.getFile();
				if (f.size !== this.size) throw await this.#fail(changed());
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
		// From the first write on: a program that writes a line each second must not hold it up for ever.
		this.#timer ??= setTimeout(() => void this.commit().catch(() => {}), Math.max(this.#keep ? PAUSE_MS : ANEW_MS, PAUSE_TIMES * this.#tookMs));
	}

	async #old(from: number, to: number): Promise<Uint8Array> {
		return new Uint8Array(await this.#base!.slice(from, to).arrayBuffer());
	}

	/** Part i with its present content, to change it. */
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
		// The server uses the bytes again after the call.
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
			if (size === this.size) return;
			if (this.#gone && size > MOST_GONE) throw new FsError("ENOSPC", "a removed file has its content in the memory of the page");
			if (size === 0) {
				this.#stop();
				await this.#drop();
				this.#base = null;
				this.#keep = false;
			} else if (size < this.size) {
				// Bytes behind the new end must be zeros if the file grows again.
				const i = Math.floor(size / PART);
				if (size % PART) (await this.#part(i, false)).fill(0, size % PART);
				for (const k of this.#parts.keys()) if (k * PART >= size) this.#parts.delete(k);
				for (const k of this.#sent) if (k * PART >= size) this.#sent.delete(k);
				// Also in the writer, or the old end comes back if the file grows again.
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

	/** The PC still has the file that Linux saw last. Another one is not replaced, and never mixed with this content. */
	async #same(): Promise<void> {
		if (this.#seen !== stampOf(await this.#handle.getFile())) throw changed();
	}

	/** A step of a save. If it fails, the save is lost. */
	async #step(fn: () => Promise<unknown>): Promise<void> {
		try {
			await fn();
		} catch (e) {
			throw await this.#fail(e);
		}
	}

	/** Give parts to the writer, all but the newest `stay`. */
	async #send(stay: number): Promise<void> {
		const list = [...this.#parts.keys()];
		await this.#step(async () => {
			if (!this.#w) {
				await this.#same();
				this.writing = true;
				this.#w = await this.#handle.createWritable({ keepExistingData: this.#keep });
				// The old end of the file must not come back behind a cut.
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

	/** Put the content in place on the PC. */
	async #place(): Promise<void> {
		const t0 = performance.now();
		await this.#send(0);
		await this.#step(async () => {
			await this.#w!.truncate(this.size);
			// Once more, as late as possible.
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

	/** After this the PC has all that was written before the call. */
	commit(): Promise<void> {
		return this.#serial(async () => {
			this.#stop();
			if (this.#changed && !this.#gone) await this.#place();
		});
	}

	/** Give the file another name: `go` does it on the PC and gives the new handle. No other request comes between. */
	move(go: () => Promise<Handle>): Promise<void> {
		return this.#serial(async () => {
			this.#stop();
			if (this.#changed) await this.#place();
			else await this.#same();
			this.#handle = await go();
			await this.#look();
		});
	}

	/**
	 * The file of the PC goes away: `go` removes or replaces it, and no other
	 * request comes between. With `keep`, programs have it open, and they go
	 * on with the content in memory. EBUSY if it is too large for that.
	 */
	leave(keep: boolean, go: () => Promise<void>): Promise<void> {
		return this.#serial(async () => {
			if (keep) {
				if (this.size > MOST_GONE) throw new FsError("EBUSY", "a program has this large file open");
				if (this.#sent.size) await this.#place();
				if (this.#base) this.#base = new Blob([await this.#old(0, this.#base.size) as Uint8Array<ArrayBuffer>]);
			}
			// The browser removes no file that it writes.
			await this.#abort();
			await go();
			this.#gone = true;
			this.#changed = false;
			this.#stop();
		});
	}

	/** Nobody may use this content any more, for example because another folder is connected. */
	async stop(why: unknown): Promise<void> {
		this.failed ??= why;
		this.#changed = false;
		this.#stop();
		await this.#queue;
		await this.#drop();
	}
}
