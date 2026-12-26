// SPDX-License-Identifier: 0BSD
// A limit that the user sets for the files of a disk. It is a layer between
// the disk and its host: above the limit, a file that wants to grow gets the
// error of a full host. The disk then collects its garbage and continues, or
// its writes wait, as on a full drive. No write is lost, and the guest gets
// no I/O error.
//
// A guest that must see "no space left" needs more: roomOf() says how many
// bytes it can write until the limit is reached.

import type { Backend, Home, SyncFile } from "./backend.ts";
import type { SegDisk } from "./disk.ts";
import { MAX_RECORD, UNIT } from "./format.ts";
import { COLD_BUF, LOG_BUF } from "./log.ts";

const full = (limit: number) => Object.assign(new Error(`the files of the disk have reached their limit of ${limit} bytes`), { name: "QuotaExceededError" });

/** One limit for all files of a disk. */
export class Limit {
	/** Bytes that all files can have together. A change counts from the next growth of a file; after a higher limit call retry() of the disk. */
	bytes: number;
	#size = new Map<string, number>();
	#used = 0;

	constructor(bytes = Infinity) {
		this.bytes = bytes;
	}

	/** Bytes that the files have now. The space that the host really uses can be less, never more. */
	get used(): number {
		return this.#used;
	}

	#set(file: string, size: number): void {
		this.#used += size - (this.#size.get(file) ?? 0);
		this.#size.set(file, size);
	}

	#drop(file: string): void {
		this.#used -= this.#size.get(file) ?? 0;
		this.#size.delete(file);
	}

	/** Call `change`, which makes the file `size` bytes long. A file that does not grow is never refused. */
	#to(file: string, size: number, change: () => number | void): void {
		const more = size - this.#size.get(file)!;
		if (more > 0 && this.#used + more > this.bytes) throw full(this.bytes);
		change();
		this.#set(file, size);
	}

	#file(id: string, f: SyncFile): SyncFile {
		this.#set(id, f.getSize());
		const out: SyncFile = {
			read: (buf, o) => f.read(buf, o),
			write: (buf, o) => {
				const end = o.at + buf.length;
				if (end <= this.#size.get(id)!) return f.write(buf, o);
				let n = 0;
				this.#to(id, end, () => { n = f.write(buf, o); });
				// The host wrote a part only.
				if (n < buf.length) this.#set(id, f.getSize());
				return n;
			},
			truncate: (size) => this.#to(id, size, () => f.truncate(size)),
			getSize: () => f.getSize(),
			flush: () => f.flush(),
			close: () => f.close(),
		};
		if (f.flushLater) out.flushLater = () => f.flushLater!();
		if (f.settle) out.settle = () => f.settle!();
		return out;
	}

	/** The files of one directory. `at` is its name, for a home. */
	files(be: Backend, at = ""): Backend {
		const out: Backend = {
			fitsLimit: (bytes) => this.#used + bytes <= this.bytes,
			list: () => be.list(),
			open: async (name, create) => this.#file(at + name, await be.open(name, create)),
			size: (name) => be.size(name),
			remove: async (name) => {
				await be.remove(name);
				this.#drop(at + name);
			},
			syncNames: () => be.syncNames(),
			end: () => be.end?.(),
		};
		return out;
	}

	home(h: Home): Home {
		return {
			top: this.files(h.top),
			dirs: () => h.dirs(),
			dir: async (name, create) => this.files(await h.dir(name, create), `${name}/`),
			removeDir: async (name) => {
				await h.removeDir(name);
				for (const f of [...this.#size.keys()]) if (f.startsWith(`${name}/`)) this.#drop(f);
			},
		};
	}

	/** Count the files that nobody has opened yet. A start does not wait for it: until it ends, the limit is not exact. */
	async count(h: Home): Promise<void> {
		const each = async (be: Backend, at: string) => {
			const names = (await be.list()).filter((n) => !this.#size.has(at + n));
			let next = 0;
			await Promise.all(Array.from({ length: 8 }, async () => {
				while (next < names.length) {
					const name = names[next++]!, size = await be.size(name).catch(() => 0);
					// Opened during the wait: then its size is known.
					if (!this.#size.has(at + name)) this.#set(at + name, size);
				}
			}));
		};
		await each(h.top, "");
		for (const d of await h.dirs()) await each(await h.dir(d, false), `${d}/`);
	}
}

/** The part of the limit that stays free, so that the collector finds garbage and has little to copy. */
const SPARE = 0.1;
/** The most that a record adds to its data: one block that does not compress. */
const RECORD_COST = 1 + UNIT / 4096;

/**
 * Bytes that the guest can still write to blocks that are empty now, also if
 * nothing compresses. Garbage counts as free, because the disk collects it
 * before it refuses a write.
 */
export function roomOf(d: SegDisk, limit: number): number {
	if (limit === Infinity) return Infinity;
	const { store: s, ckpt } = d.keeper, { segs } = s, seg = s.segBytes;
	let live = 0;
	for (let i = 0; i < segs.count; i++) if (segs.live[i]) live += segs.used[i]! - segs.garbage(i);
	// The reserve (keeper.ts), two heads and two segments that are open in advance, and the checkpoints.
	const fixed = 2 * seg + Math.max(seg / 4, LOG_BUF + COLD_BUF + 2 * MAX_RECORD) + 4 * seg + 4 * ckpt.size;
	// A segment has no record in its last bytes if the next one can be longer than they are.
	const full = 1 - (MAX_RECORD + UNIT) / seg;
	return Math.max(0, Math.floor(((limit - fixed) * full * (1 - SPARE) - live) / RECORD_COST));
}
