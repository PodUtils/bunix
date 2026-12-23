// SPDX-License-Identifier: 0BSD
// The on-disk format: sizes, the record header and the superblock. README.md
// has the layout and the reason for each rule.
//
// A record is a 32-byte header and its payload, padded to UNIT bytes:
//    0 u32 hash     XXH32 of the bytes 4 to the end of the payload, seed: uid
//    4 u16 magic    8 bits type, 8 bits codec follow
//    8 u32 epoch    the session that wrote the record
//   12 u32 seq low  number of the record in the log (48 bits)
//   16 u16 seq high
//   18 u16 mask     DATA: the blocks of the cluster in the payload
//   20 u32 length   of the payload
//   24 u32 where    DATA: cluster number. TRIM: first block.
//                   LINK and EPOCH: the epoch before this record
//   28 u32 arg      DATA: mask of blocks that become zero. TRIM: block count.
//                   LINK: next segment

import type { Codec } from "./codec.ts";

export const BLOCK = 4096;
/** Blocks in a cluster: the unit of compression. */
export const CLUSTER_BLOCKS = 16;
export const CLUSTER = BLOCK * CLUSTER_BLOCKS;
/** Records start at a multiple of this. */
export const UNIT = 64;
export const HEADER = 32;
/** The largest record. */
export const MAX_RECORD = CLUSTER + UNIT;
/** Bits of a location: the unit in the segment, then the segment number. */
export const UNIT_BITS = 19;
/** The largest segment (UNIT << UNIT_BITS), and the most segments. */
export const MAX_SEGMENT = 32 * 1048576;
export const MAX_SLOTS = 8192;

export const DATA = 1, TRIM = 2, LINK = 3, EPOCH = 4;
export const RAW = 0, LZ4 = 1;
const RECORD_MAGIC = 0x4c53;

export const SUPER = "super", RESERVE = "reserve";
export const CKPT = ["ckpt-a", "ckpt-b"] as const;
export const segName = (n: number): string => `seg-${String(n).padStart(4, "0")}`;

/** A record takes a multiple of UNIT bytes. */
export const padded = (n: number): number => (n + UNIT - 1) & -UNIT;

export function popcount(m: number): number {
	m -= m >>> 1 & 0x5555;
	m = (m & 0x3333) + (m >>> 2 & 0x3333);
	m = m + (m >>> 4) & 0x0f0f;
	return m + (m >>> 8) & 0x1f;
}

export interface Record {
	type: number;
	codec: number;
	epoch: number;
	seq: number;
	mask: number;
	length: number;
	where: number;
	arg: number;
}

/** Write a header at address p of the codec memory; the payload is already there. The result is the padded size. */
export function putRecord(c: Codec, p: number, r: Record, seed: number): number {
	const dv = c.dv, end = HEADER + r.length, size = padded(end);
	dv.setUint16(p + 4, RECORD_MAGIC, true);
	dv.setUint8(p + 6, r.type);
	dv.setUint8(p + 7, r.codec);
	dv.setUint32(p + 8, r.epoch, true);
	dv.setUint32(p + 12, r.seq >>> 0, true);
	dv.setUint16(p + 16, Math.floor(r.seq / 0x100000000), true);
	dv.setUint16(p + 18, r.mask, true);
	dv.setUint32(p + 20, r.length, true);
	dv.setUint32(p + 24, r.where, true);
	dv.setUint32(p + 28, r.arg, true);
	c.u8.fill(0, p + end, p + size);
	dv.setUint32(p, c.hash(p + 4, end - 4, seed), true);
	return size;
}

/** The header at address p, or null if it cannot be one. This does not check the hash. */
export function getHeader(c: Codec, p: number): Record | null {
	const dv = c.dv;
	if (dv.getUint16(p + 4, true) !== RECORD_MAGIC) return null;
	const length = dv.getUint32(p + 20, true);
	if (length > CLUSTER) return null;
	return {
		type: dv.getUint8(p + 6), codec: dv.getUint8(p + 7), epoch: dv.getUint32(p + 8, true),
		seq: dv.getUint32(p + 12, true) + dv.getUint16(p + 16, true) * 0x100000000,
		mask: dv.getUint16(p + 18, true), length, where: dv.getUint32(p + 24, true), arg: dv.getUint32(p + 28, true),
	};
}

/** The record at address p is complete and correct. */
export function checkRecord(c: Codec, p: number, r: Record, seed: number): boolean {
	return c.dv.getUint32(p, true) === c.hash(p + 4, HEADER + r.length - 4, seed);
}

/** The superblock: what the disk is. It changes only at a format, a grow and a new write generation. */
export interface Super {
	version: 1;
	/** The slot with the larger number is the current one. */
	seq: number;
	/** 32 hexadecimal digits. The first 8 are the seed of each hash. */
	uid: string;
	/** Bytes that the guest sees. */
	size: number;
	/** Bytes in a full segment. */
	segment: number;
	/** The format is complete. */
	complete: boolean;
	/** The write generation, for machine snapshots. */
	gen: number;
	/** A free text for the caller: what the disk is. */
	identity: string;
	created: number;
}

export const SUPER_SLOT = 4096;
const SUPER_MAGIC = "SEGLOG\r\n";

export const seedOf = (uid: string): number => parseInt(uid.slice(0, 8), 16) >>> 0;

/** One superblock slot: magic, u32 length, u32 hash, then JSON. */
export function encodeSuper(c: Codec, scratch: number, s: Super): Uint8Array {
	const json = new TextEncoder().encode(JSON.stringify(s));
	if (json.length > SUPER_SLOT - 16) throw new Error("the superblock is too large");
	c.u8.set(json, scratch);
	const out = new Uint8Array(SUPER_SLOT), dv = new DataView(out.buffer);
	for (let i = 0; i < 8; i++) out[i] = SUPER_MAGIC.charCodeAt(i);
	dv.setUint32(8, json.length, true);
	dv.setUint32(12, c.hash(scratch, json.length, 0), true);
	out.set(json, 16);
	return out;
}

/** The newer correct slot, or null. */
export function decodeSuper(c: Codec, scratch: number, bytes: Uint8Array): Super | null {
	let best: Super | null = null;
	for (let at = 0; at + SUPER_SLOT <= bytes.length; at += SUPER_SLOT) {
		const s = bytes.subarray(at, at + SUPER_SLOT), dv = new DataView(s.buffer, s.byteOffset, s.length);
		if ([...SUPER_MAGIC].some((ch, i) => s[i] !== ch.charCodeAt(0))) continue;
		const n = dv.getUint32(8, true);
		if (n > SUPER_SLOT - 16) continue;
		const json = s.slice(16, 16 + n);
		c.u8.set(json, scratch);
		if (c.hash(scratch, n, 0) !== dv.getUint32(12, true)) continue;
		const v = JSON.parse(new TextDecoder().decode(json)) as Super;
		if (v.version === 1 && (!best || v.seq > best.seq)) best = v;
	}
	return best;
}
