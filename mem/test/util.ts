// SPDX-License-Identifier: 0BSD
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { FileDir, SyncFile } from "../src/files.ts";

/** The codec module that build.sh made: the one of mem/ or that of app/, in the directories that the variables name, or in the usual ones. */
export function codecWasm(): Uint8Array<ArrayBuffer> {
	const { OUT, WORK } = process.env, here = import.meta.dirname, dirs = [OUT, WORK, join(here, "../dist"), join(here, "../../app/.work")].filter((d) => d !== undefined);
	const file = dirs.map((d) => join(d, "codec.wasm")).find((f) => existsSync(f));
	if (!file) throw new Error(`no codec.wasm in ${dirs.join(", ")}: run build.sh first`);
	return new Uint8Array(readFileSync(file));
}

/** Thrown by a MemDir write at the point where the test wants a crash. */
export class Crash extends Error {}

type Write = { at: number; data: Uint8Array | null };

/** File contents that writes change in place. */
class Content {
	#b = new Uint8Array(0);
	size = 0;

	get bytes(): Uint8Array {
		return this.#b.subarray(0, this.size);
	}

	apply(w: Write): void {
		const end = w.data ? w.at + w.data.length : w.at;
		if (end > this.#b.length) {
			const b = new Uint8Array(Math.max(end, this.#b.length * 2));
			b.set(this.bytes);
			this.#b = b;
		}
		if (w.data) {
			this.#b.set(w.data, w.at);
			this.size = Math.max(this.size, end);
		} else {
			if (end < this.size) this.#b.fill(0, end, this.size);
			this.size = end;
		}
	}
}

interface Node {
	/** The content that a running program sees. */
	now: Content;
	/** The content that is on the disk for sure. */
	safe: Content;
	/** Writes and truncates since the last flush, in order. */
	log: Write[];
	open: boolean;
	/** Handles that share the file. */
	shared: number;
}

/**
 * A model of the origin's file system with crashes. After crash() each write
 * that was not flushed is there, is not there, or is there in part (in units
 * of 512 bytes), and later writes can survive earlier ones.
 */
export class MemDir implements FileDir {
	readonly files = new Map<string, Node>();
	/** Counts down with each write, truncate and flush; the one at 0 crashes. */
	fuse = Infinity;
	rand: () => number;
	/** Each write fails: no space. */
	full = false;

	constructor(rand: () => number = Math.random) {
		this.rand = rand;
	}

	#step(): void {
		if (this.fuse-- <= 0) throw new Crash("crash");
	}

	async list(): Promise<string[]> {
		return [...this.files.keys()];
	}

	async remove(name: string): Promise<void> {
		this.files.delete(name);
	}

	/** In this model a name is on the disk at once. */
	async syncNames(): Promise<void> {}

	async size(name: string): Promise<number> {
		return this.files.get(name)!.now.size;
	}

	/** The bytes that a program sees, to look at or to damage. */
	bytes(name: string): Uint8Array {
		return this.files.get(name)!.now.bytes;
	}

	async open(name: string, create: boolean, shared = false): Promise<SyncFile> {
		let n = this.files.get(name);
		if (!n) {
			if (!create) throw new DOMException("no such file", "NotFoundError");
			this.files.set(name, n = { now: new Content(), safe: new Content(), log: [], open: false, shared: 0 });
		}
		if (n.open || n.shared && !shared) throw Object.assign(new Error("in use"), { name: "DiskInUseError" });
		if (shared) n.shared++;
		else n.open = true;
		const f = n;
		const change = (w: Write) => {
			this.#step();
			f.now.apply(w);
			f.log.push(w);
		};
		return {
			read: (buf, { at }) => {
				const part = f.now.bytes.subarray(at, at + buf.length);
				buf.set(part);
				return part.length;
			},
			write: (buf, { at }) => {
				if (this.full) throw new DOMException("no space", "QuotaExceededError");
				change({ at, data: buf.slice() });
				return buf.length;
			},
			getSize: () => f.now.size,
			truncate: (size) => change({ at: size, data: null }),
			flush: () => {
				this.#step();
				for (const w of f.log) f.safe.apply(w);
				f.log = [];
			},
			close: () => {
				if (shared) f.shared--;
				else f.open = false;
			},
		};
	}

	/** The power goes off. `kill` is a dead process only: the system keeps every write. */
	crash(kill = false): void {
		this.fuse = Infinity;
		for (const f of this.files.values()) {
			for (const w of f.log) {
				const r = kill ? 0.5 : this.rand();
				if (r < 0.4) continue;
				if (!w.data || r < 0.7) f.safe.apply(w);
				else for (let p = 0; p < w.data.length; p += 512) if (this.rand() < 0.5) f.safe.apply({ at: w.at + p, data: w.data.subarray(p, p + 512) });
			}
			f.now = new Content();
			f.now.apply({ at: 0, data: f.safe.bytes });
			f.log = [];
			f.open = false;
			f.shared = 0;
		}
	}
}

/** A small random generator with a seed, so that a failure can be run again. */
export function rng(seed: number): () => number {
	let s = seed >>> 0;
	return () => {
		s = (s + 0x6d2b79f5) >>> 0;
		let t = Math.imul(s ^ (s >>> 15), 1 | s);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}
