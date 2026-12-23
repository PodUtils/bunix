// SPDX-License-Identifier: 0BSD
// The superblock: what a disk is. The file `super` has two slots of 4096
// bytes. The first 64 bytes of a slot are the same in EACH version of the
// format, now and later:
//
//    0 8 bytes  magic
//    8 u32 hash     XXH32 of the bytes 12 to 4095, seed 0
//   12 u32 version
//   16 u32 refuse   features that a program must know, or it does not open the disk
//   20 u32 ignore   features that a program can ignore: the disk stays correct without them
//   24 u32 seq low  the slot with the largest number is the current one
//   28 u32 seq high
//   32 u32 length   of the content, which is JSON in version 1
//   36 zeros
//
// Two rules keep an old program away from a newer disk:
//
//   1. A reader selects the newest slot with a correct hash first, and only
//      then reads its version. If it does not know the version or a feature
//      in `refuse`, it writes nothing.
//   2. A change is durable in both slots before anything on the disk depends
//      on it. So one damaged slot never brings an old state back, and a
//      program that changes the format changes both slots first.

import { UnsupportedDiskError, writeFully, type SyncFile } from "./backend.ts";
import type { Codec } from "./codec.ts";

export const VERSION = 1;
/** The bits of `refuse` that this program knows. */
const KNOWN = 0;

/** One state of the content: a disk and its write generation. */
export interface Point {
	id: string;
	gen: number;
}

/** The superblock changes only at a format, a growth and a new write generation. */
export interface Super {
	seq: number;
	refuse: number;
	ignore: number;
	/** This disk: 32 hexadecimal digits, new for each format, import and copy. */
	id: string;
	/** The machine that owns the disk, or "". */
	machine: string;
	/** 32 hexadecimal digits. The first 8 are the seed of each hash. */
	uid: string;
	/** Bytes that the guest sees. */
	size: number;
	/** Bytes in a full segment. */
	segment: number;
	/** The format is complete. */
	complete: boolean;
	/** The write generation: 0 until the first write after the format or the import. */
	gen: number;
	/** The point that this disk was copied from. */
	parent: Point | null;
	/** A free text for the caller: what the disk is. */
	identity: string;
	created: number;
}

export const SUPER_SLOT = 4096;
const HEAD = 64, MAGIC = "SEGLOG\r\n";

export const seedOf = (uid: string): number => parseInt(uid.slice(0, 8), 16) >>> 0;

/** An error if this program does not know the version or the features of a part of the disk. */
export function mustKnow(what: string, version: number, refuse: number): void {
	if (version !== VERSION || refuse & ~KNOWN) throw new UnsupportedDiskError(what, version, refuse);
}

/** One slot. */
export function encodeSuper(c: Codec, scratch: number, s: Super): Uint8Array {
	const { seq, refuse, ignore, ...rest } = s, json = new TextEncoder().encode(JSON.stringify(rest));
	if (json.length > SUPER_SLOT - HEAD) throw new Error("the superblock is too large");
	const out = new Uint8Array(SUPER_SLOT), dv = new DataView(out.buffer);
	for (let i = 0; i < 8; i++) out[i] = MAGIC.charCodeAt(i);
	[VERSION, refuse, ignore, seq >>> 0, Math.floor(seq / 0x100000000), json.length].forEach((v, i) => dv.setUint32(12 + 4 * i, v, true));
	out.set(json, HEAD);
	c.u8.set(out, scratch);
	dv.setUint32(8, c.hash(scratch + 12, SUPER_SLOT - 12, 0), true);
	return out;
}

/**
 * The newest correct slot. `partial`: a format or an import began and did
 * not end. `none`: no slot is correct; the other files say why.
 */
export type Found = { state: "ok" | "partial"; super: Super } | { state: "unsupported"; version: number; refuse: number } | { state: "none" };

export function findSuper(c: Codec, scratch: number, bytes: Uint8Array): Found {
	let best: DataView | null = null, seq = -1;
	for (let at = 0; at + SUPER_SLOT <= bytes.length; at += SUPER_SLOT) {
		const s = bytes.slice(at, at + SUPER_SLOT), dv = new DataView(s.buffer);
		if ([...MAGIC].some((ch, i) => s[i] !== ch.charCodeAt(0))) continue;
		c.u8.set(s, scratch);
		if (c.hash(scratch + 12, SUPER_SLOT - 12, 0) !== dv.getUint32(8, true)) continue;
		const n = dv.getUint32(24, true) + dv.getUint32(28, true) * 0x100000000;
		if (n <= seq) continue;
		seq = n;
		best = dv;
	}
	if (!best) return { state: "none" };
	const version = best.getUint32(12, true), refuse = best.getUint32(16, true);
	if (version !== VERSION || refuse & ~KNOWN) return { state: "unsupported", version, refuse };
	const json = new Uint8Array(best.buffer, HEAD, best.getUint32(32, true));
	// Keys that this program does not know stay in the object, and thus on the disk.
	const s: Super = { ...JSON.parse(new TextDecoder().decode(json)), seq, refuse, ignore: best.getUint32(20, true) };
	return { state: s.complete ? "ok" : "partial", super: s };
}

/** Write a superblock to both slots, one after the other, each durable. The result has its new number. */
export function writeSuper(c: Codec, scratch: number, f: SyncFile, s: Super): Super {
	let next = s;
	for (let i = 0; i < 2; i++) {
		next = { ...next, seq: next.seq + 1 };
		writeFully(f, encodeSuper(c, scratch, next), (next.seq & 1) * SUPER_SLOT);
		f.flush();
	}
	return next;
}
