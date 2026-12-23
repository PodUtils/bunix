// SPDX-License-Identifier: 0BSD
// Simulate file failures, power loss and planted damage for the saved-memory test.

import { FRAME_HEAD } from "../src/codec.ts";
import type { SyncFile } from "../src/files.ts";
import { DATA, SLOT } from "../src/snaphead.ts";
import { FILES } from "../src/snapfile.ts";
import { MemDir } from "./util.ts";

export type Event = { name: string; op: "write" | "flush" | "truncate"; at: number };
export const snapshotName = (name: string) => FILES.some(f => f === name);

export class Failure extends Error {
	page: number;
	constructor(reason: string, page = -1) {
		super(reason);
		this.page = page;
	}
}

export const interrupted = new Error("session ended");
export const closed = new Error("handle closed");
export const writeError = new Error("injected write failure");
export const flushError = new Error("injected flush failure");
export const noSpace = new DOMException("injected drive full", "QuotaExceededError");
export const aborted = new Error("injected abort");

export class Drive extends MemDir {
	stableNames = new Set<string>();
	generation = 0;
	before?: (event: Event) => void;
	after?: (event: Event) => void;
	short = false;
	outOfSpace = false;
	mutant = 0;
	headCandidates = new Set<number>();
	oldFrame?: Uint8Array;
	newFrame?: { name: string; at: number };
	lastWrite = new Map<string, number>();

	override syncNames(): Promise<void> {
		for (const name of this.files.keys()) this.stableNames.add(name);
		return Promise.resolve();
	}

	restart(power: boolean, discardDirty = false) {
		this.generation++;
		for (const [name, f] of this.files) {
			f.open = false;
			f.shared = 0;
			if (!power) continue;
			if (!this.stableNames.has(name) && this.rand() < 0.5) {
				this.files.delete(name);
				continue;
			}
			this.stableNames.add(name);
			for (const w of f.log) {
				if (discardDirty) continue;
				if (!w.data) {
					if (this.rand() < 0.5) f.safe.apply(w);
					continue;
				}
				// An unaligned write can touch two sectors with fewer than 512 bytes.
				for (let p = 0; p < w.data.length;) {
					const at = w.at + p;
					const n = Math.min(512 - at % 512, w.data.length - p);
					if (this.rand() < 0.5) f.safe.apply({ at, data: w.data.subarray(p, p + n) });
					p += n;
				}
			}
			f.log.length = 0;
			f.now.apply({ at: 0, data: null });
			f.now.apply({ at: 0, data: f.safe.bytes });
		}
	}

	later(name: string) {
		const f = this.files.get(name)!;
		const prefix = f.log.slice();
		queueMicrotask(() => {
			// A successful flush or a power cut may have consumed these writes.
			if (!prefix.length || f.log[0] !== prefix[0]) return;
			for (const w of prefix) f.safe.apply(w);
			f.log.splice(0, prefix.length);
		});
	}

	baselinePayload(): Uint8Array {
		const baseline = FILES.find(n => this.bytes(n).length > DATA)!;
		const bytes = this.bytes(baseline);
		const size = new DataView(bytes.buffer, bytes.byteOffset + DATA).getUint32(8, true);
		return bytes.slice(DATA + FRAME_HEAD, DATA + FRAME_HEAD + size);
	}

	startPlant(which: number) {
		this.newFrame = undefined;
		this.mutant = which;
	}

	finishPlant(which: number, earlierPayload: Uint8Array) {
		this.mutant = 0;
		if (which === 3 && this.newFrame) {
			const f = this.newFrame;
			const at = f.at + FRAME_HEAD, bytes = this.bytes(f.name);
			const len = new DataView(bytes.buffer, bytes.byteOffset + f.at).getUint32(8, true);
			const n = Math.min(8, len, earlierPayload.length);
			const current = Buffer.from(bytes.subarray(at, at + n));
			let off = 0;
			while (off + n <= earlierPayload.length && current.equals(earlierPayload.subarray(off, off + n))) off++;
			if (!n || off + n > earlierPayload.length) throw new Failure("could not select distinct writes for plant 3");
			this.oldFrame = earlierPayload.slice(off, off + n);
		}
		if (which !== 2 && which !== 3) return;
		const frame = this.newFrame;
		if (!frame) throw new Failure("plant could not locate the new frame");
		const f = this.files.get(frame.name)!;
		const at = frame.at + FRAME_HEAD;
		const data = which === 2 ? Uint8Array.of(f.now.bytes[at]! ^ 1) : this.oldFrame;
		if (!data?.length) throw new Failure("plant could not locate the old frame");
		const change = { at, data };
		f.now.apply(change);
		f.safe.apply(change);
	}

	override async open(name: string, create: boolean, shared = false): Promise<SyncFile> {
		const handle = await super.open(name, create, shared);
		const gen = this.generation;
		let live = true;
		const guard = () => {
			if (gen !== this.generation) throw interrupted;
			if (!live) throw closed;
		};
		const begin = (e: Event) => {
			guard();
			this.before?.(e);
			guard();
		};
		const snap = snapshotName(name);
		return {
			getSize: () => { guard(); return handle.getSize(); },
			read: (b, o) => { guard(); return handle.read(b, o); },
			write: (b, { at }) => {
				const e: Event = { name, op: "write", at };
				begin(e);
				if (this.outOfSpace) throw noSpace;
				let count = b.length;
				if (this.short && snap && count > 1) {
					this.short = false;
					count = Math.max(1, Math.floor(count / 2));
				}
				if (snap && at < DATA && b[0] === 66 && b.length === SLOT) {
					// A failed save may become visible once it tries to publish its head.
					const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
					const h = JSON.parse(Buffer.from(b.subarray(32, 32 + dv.getUint32(16, true))).toString("utf8"));
					const tag = Number(Buffer.from(this.bytes(name).subarray(h.meta, h.meta + h.metaBytes)).toString("utf8"));
					this.headCandidates.add(tag);
				}
				if (snap && at >= DATA && b.length > FRAME_HEAD &&
					new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(0, true) === 0x46585342) {
					this.oldFrame ??= b.slice(FRAME_HEAD, FRAME_HEAD + 8);
					this.newFrame = { name, at };
				}
				const n = handle.write(b.subarray(0, count), { at });
				this.lastWrite.set(name, at);
				this.after?.(e);
				return n;
			},
			truncate: size => {
				const e: Event = { name, op: "truncate", at: size };
				begin(e);
				handle.truncate(size);
				this.after?.(e);
			},
			flush: () => {
				const e: Event = { name, op: "flush", at: this.lastWrite.get(name) ?? -1 };
				begin(e);
				if (snap && this.mutant === 4 && e.at < DATA) {
					// Verification saw the cached frames. Only the metadata and slot reach disk.
					const f = this.files.get(name)!;
					const slot = f.now.bytes.subarray(e.at, e.at + SLOT);
					const len = new DataView(slot.buffer, slot.byteOffset, SLOT).getUint32(16, true);
					const h = JSON.parse(Buffer.from(slot.subarray(32, 32 + len)).toString("utf8"));
					f.safe.apply({ at: h.meta, data: f.now.bytes.subarray(h.meta, h.meta + h.metaBytes) });
					f.safe.apply({ at: e.at, data: slot });
				} else if (!snap || (this.mutant !== 1 && this.mutant !== 4)) {
					handle.flush();
				}
				this.after?.(e);
			},
			close: () => {
				if (live && gen === this.generation) handle.close();
				live = false;
			},
		};
	}
}
