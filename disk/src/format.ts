// SPDX-License-Identifier: 0BSD
// The on-disk format: sizes, names and the record header. README.md has the
// layout and the reason for each rule; super.ts has the superblock.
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
//
// Each version of the format has this header, and new records get new types
// or codecs. So an old program sees a record that it does not know, and does
// not take it for the end of the log.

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

/** The files of a disk, and the file beside its directory (home.ts). The handle of the first two is a lock. */
export const SUPER = "super", CURRENT = "current", RESERVE = "reserve";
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
