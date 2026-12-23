// SPDX-License-Identifier: 0BSD
// A model of the host's files that can cut the power. It is a Backend for
// SegDisk, and it has the operations of the OpfsDiskDir of unkernel, so both
// disks run on the same model.
//
// A file has a durable image and the list of changes since its last flush().
// A power cut keeps any subset of these changes, in complete sectors; a
// truncate can be lost and a later write kept. Names have their own list: a
// create or a remove is durable only after the name database is synchronous
// with the medium, and a cut keeps the first part of the list, or any subset.

import { DiskInUseError, type Backend, type Home, type SyncFile } from "../src/backend.ts";

const SECTOR = 512;
const named = (name: string, msg: string) => Object.assign(new Error(msg), { name });

/** The power is off: no call works. */
export class PowerCut extends Error {
	override name = "PowerCut";
}

type Change = { at: number; data: Uint8Array } | { size: number };

class ModelFile {
	/** The content now (the cache of the host), and its length. */
	data: Uint8Array<ArrayBuffer> = new Uint8Array(0);
	size = 0;
	durable: Uint8Array<ArrayBuffer> = new Uint8Array(0);
	pending: Change[] = [];
	open: object | null = null;
	/** The length at the newest flushLater(). */
	flushedSize = -1;

	apply(c: Change): void {
		if ("size" in c) {
			if (c.size < this.size) this.data.fill(0, c.size, this.size);
			this.#room(c.size);
			this.size = c.size;
			return;
		}
		const end = c.at + c.data.length;
		this.#room(end);
		this.data.set(c.data, c.at);
		this.size = Math.max(this.size, end);
	}

	#room(n: number): void {
		if (n <= this.data.length) return;
		const d = new Uint8Array(Math.max(n, 2 * this.data.length));
		d.set(this.data.subarray(0, this.size));
		this.data = d;
	}

	sync(): void {
		if (!this.pending.length) return;
		this.durable = this.data.slice(0, this.size);
		this.pending = [];
	}
}

type NameChange = { name: string; file: ModelFile | null };

export interface ModelOptions {
	/** Names are durable at once (to look at the other faults only). */
	safeNames?: boolean;
	/** Files also have flushLater(): it completes at a later turn of the event loop, or at once when the length changed (as opfs.ts does). */
	later?: boolean;
	/** Bytes that all files can have together. */
	quota?: number;
	/**
	 * A random source: the host has more of what real ones do. Sectors of
	 * 4096 bytes on some of them; writes that take only a part of the bytes;
	 * no space for a write inside the length of a file; a later flush that is
	 * complete long before its answer; and cuts that lose complete files.
	 */
	hard?: () => number;
}

/** The files of one host. mount() gives the Backend of one session: after a kill or a cut, no call of it works. */
export class ModelDir {
	files = new Map<string, ModelFile>();
	#durableNames = new Map<string, ModelFile>();
	#nameChanges: NameChange[] = [];
	readonly o: ModelOptions;
	readonly #unit: number;
	/** Calls so far, and the call at which the power goes off. */
	calls = 0;
	cutAt = Infinity;
	off = false;
	quota: number;
	/** The handles of this session. */
	#session: object = {};
	/** Bytes that all writes had. */
	written = 0;
	/** Calls that change the host, or that make a change durable. */
	changes = 0;

	constructor(o: ModelOptions = {}) {
		this.o = o;
		this.quota = o.quota ?? Infinity;
		this.#unit = this.#hard(0.5) ? 4096 : SECTOR;
	}

	#hard(chance: number): boolean {
		return !!this.o.hard && this.o.hard() < chance;
	}

	/** The Backend for a new session. */
	mount(): Backend {
		const on = this.#session, live = () => {
			if (on !== this.#session) throw new PowerCut("this session is dead");
			this.#step();
		};
		return {
			list: async () => { live(); return [...this.files.keys()]; },
			open: async (name, create) => { live(); return this.#open(name, create); },
			size: async (name) => { live(); return this.#find(name).size; },
			remove: async (name) => { live(); this.#remove(name); },
			syncNames: async () => {
				live();
				this.changes++;
				this.#durableNames = new Map(this.files);
				this.#nameChanges = [];
			},
		};
	}

	/** The same files as the directory of a disk: a name with a "/" is a file in a directory. */
	home(): Home {
		const be = this.mount(), view = (at: string): Backend => ({
			list: async () => (await be.list()).filter((n) => n.startsWith(at) && !n.includes("/", at.length)).map((n) => n.slice(at.length)),
			open: (n, create) => be.open(at + n, create),
			size: (n) => be.size(at + n),
			remove: (n) => be.remove(at + n),
			syncNames: () => be.syncNames(),
		});
		const dirs = async () => [...new Set((await be.list()).filter((n) => n.includes("/")).map((n) => n.split("/")[0]!))];
		return {
			top: view(""), dirs,
			dir: async (name, create) => {
				if (!create && !(await dirs()).includes(name)) throw named("NotFoundError", `${name}: not found`);
				return view(`${name}/`);
			},
			removeDir: async (name) => {
				const all = (await be.list()).filter((n) => n.startsWith(`${name}/`));
				if (all.some((n) => this.files.get(n)!.open)) throw new DiskInUseError(`${name}: open`);
				for (const n of all) await be.remove(n);
			},
		};
	}

	#step(): void {
		if (this.off) throw new PowerCut("the power is off");
		if (++this.calls >= this.cutAt) {
			this.off = true;
			throw new PowerCut("power cut");
		}
	}

	get bytes(): number {
		let n = 0;
		for (const f of this.files.values()) n += f.size;
		return n;
	}

	#find(name: string): ModelFile {
		const f = this.files.get(name);
		if (!f) throw named("NotFoundError", `${name}: not found`);
		return f;
	}

	#open(name: string, create: boolean): SyncFile {
		let f = this.files.get(name);
		if (!f) {
			if (!create) throw named("NotFoundError", `${name}: not found`);
			this.changes++;
			f = new ModelFile();
			this.files.set(name, f);
			this.#name({ name, file: f });
		}
		if (f.open === this.#session) throw new DiskInUseError(`${name}: open elsewhere`);
		f.open = this.#session;
		return this.#handle(f, this.#session);
	}

	#name(c: NameChange): void {
		if (this.o.safeNames) this.#applyName(this.#durableNames, c);
		else this.#nameChanges.push(c);
	}

	#applyName(m: Map<string, ModelFile>, c: NameChange): void {
		if (c.file) m.set(c.name, c.file);
		else m.delete(c.name);
	}

	#handle(f: ModelFile, session: object): SyncFile {
		let closed = false;
		const live = () => {
			if (session !== this.#session) throw new PowerCut("this session is dead");
			this.#step();
			if (closed) throw named("InvalidStateError", "the handle is closed");
		};
		const change = (c: Change) => {
			this.changes++;
			f.apply(c);
			f.pending.push(c);
		};
		return {
			read: (buf, { at }) => {
				live();
				const n = Math.max(0, Math.min(buf.length, f.size - at));
				buf.set(f.data.subarray(at, at + n));
				return n;
			},
			write: (buf, { at }) => {
				live();
				if (buf.length > SECTOR && this.#hard(0.03)) buf = buf.subarray(0, 1 + Math.floor(this.o.hard!() * (buf.length - 1)));
				if (this.bytes >= this.quota && this.#hard(0.3)) throw named("QuotaExceededError", "no space inside the length of the file");
				const more = at + buf.length - f.size;
				if (more > 0 && this.bytes + more > this.quota) throw named("QuotaExceededError", "no space");
				change({ at, data: buf.slice() });
				this.written += buf.length;
				return buf.length;
			},
			truncate: (size) => {
				live();
				if (size > f.size && this.bytes + size - f.size > this.quota) throw named("QuotaExceededError", "no space");
				if (size !== f.size) change({ size });
			},
			getSize: () => {
				live();
				return f.size;
			},
			flush: () => {
				live();
				this.changes++;
				f.sync();
			},
			...(this.o.later ? { flushLater: () => {
				live();
				this.changes++;
				const same = f.size === f.flushedSize;
				f.flushedSize = f.size;
				const early = this.#hard(0.5);
				if (!same || early) f.sync();
				if (!same) return null;
				return new Promise<void>((done, fail) => setImmediate(() => {
					if (session !== this.#session || this.off) return fail(new PowerCut("the flush did not complete"));
					if (!early) f.sync();
					done();
				}));
			} } : {}),
			close: () => {
				if (!closed && session === this.#session) f.open = null;
				closed = true;
			},
		};
	}

	#remove(name: string): void {
		const f = this.files.get(name);
		if (!f) return;
		if (f.open === this.#session) throw new DiskInUseError(`${name}: open`);
		this.changes++;
		this.files.delete(name);
		this.#name({ name, file: null });
	}

	/** The tab or the browser ends: all completed calls stay in the cache of the host. */
	kill(): void {
		this.#session = {};
		this.off = false;
		this.cutAt = Infinity;
		for (const f of this.files.values()) f.open = null;
	}

	/** The power goes off: each file goes back to its durable image plus a random part of its later changes. */
	powerCut(r: () => number): void {
		const names = new Map(this.#durableNames);
		if (r() < 0.5) for (const c of this.#nameChanges.slice(0, Math.floor(r() * (this.#nameChanges.length + 1)))) this.#applyName(names, c);
		else for (const c of this.#nameChanges) if (r() < 0.5) this.#applyName(names, c);
		// One style for each cut: nearly nothing, a half, or nearly all of the changes reach the medium.
		const style = [0.05, 0.5, 0.95][Math.floor(r() * 3)]!, whole = this.#hard(0.25), unit = this.#unit;
		for (const f of new Set([...names.values()])) {
			const p = whole ? Number(this.#hard(0.5)) : style;
			const after = new ModelFile();
			after.data = f.durable.slice();
			after.size = f.durable.length;
			let keepSize = r() < 0.5;
			for (const c of f.pending) {
				if ("size" in c) {
					if (r() < p) after.apply(c);
					continue;
				}
				for (let i = 0, end = 0; i < c.data.length; i = end) {
					end = Math.min(c.data.length, i + unit - (c.at + i) % unit);
					if (r() < p) after.apply({ at: c.at + i, data: c.data.subarray(i, end) });
				}
				// The length of the file can reach the medium without the data.
				if (keepSize && r() < p && after.size < c.at + c.data.length) after.apply({ size: c.at + c.data.length });
			}
			f.data = after.data;
			f.size = after.size;
			f.durable = after.data.slice(0, after.size);
			f.pending = [];
		}
		this.files = names;
		this.#durableNames = new Map(names);
		this.#nameChanges = [];
		this.kill();
	}

	/** Put files on the medium, as another program would. */
	load(files: Record<string, Uint8Array>): void {
		for (const [name, data] of Object.entries(files)) {
			const f = new ModelFile();
			f.data = data.slice();
			f.durable = data.slice();
			f.size = data.length;
			this.files.set(name, f);
			this.#durableNames.set(name, f);
		}
	}

	/** The content of all files now. */
	dump(): Record<string, Uint8Array> {
		return Object.fromEntries([...this.files].map(([name, f]) => [name, f.data.slice(0, f.size)]));
	}

	/** Damage: change bytes of the durable image of a file. */
	damage(name: string, at: number, n = 1): void {
		const f = this.files.get(name)!;
		for (let i = at; i < Math.min(at + n, f.size); i++) f.data[i] = f.data[i]! ^ 0x5a;
		f.durable = f.data.slice(0, f.size);
		f.pending = [];
	}
}
