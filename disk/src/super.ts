// SPDX-License-Identifier: 0BSD
// The superblock: what a disk is. slots.ts has the format of its file, and
// the rules for programs of a different version.

import type { SyncFile } from "./backend.ts";
import type { Codec } from "./codec.ts";
import { encodeSlot, findSlot, settleSlots, writeSlots, type Found, type Slot } from "./slots.ts";

/** One state of the content: a disk and its write generation. */
export interface Point {
	id: string;
	gen: number;
}

/** The random part of a write generation. */
const RANDOM = 2 ** 26;

/**
 * The write generation after `gen`: a count, and 26 random bits below it. If
 * the files of a disk are on two computers (a synchronized or a restored
 * browser profile), both go on from the same generation. The random bits keep
 * a machine snapshot of one away from the other. The count is good for 2^27
 * generations: 255 years with one in each minute.
 */
export function nextGen(gen: number): number {
	const next = (Math.floor(gen / RANDOM) + 1) * RANDOM + crypto.getRandomValues(new Uint32Array(1))[0]! % RANDOM;
	if (!Number.isSafeInteger(next)) throw new Error("the disk has no more write generations: export it, and import it as a new one");
	return next;
}

/** The superblock changes only at a format, a growth, a switch to an import and a new write generation. */
export interface Super extends Slot {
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
	/** The write generation: 0 until the first write after the format or the import, then from nextGen(). */
	gen: number;
	/** The point that this disk was copied from. */
	parent: Point | null;
	/** An import that is not the disk of a machine yet (home.ts). */
	staged?: boolean;
	/** A free text for the caller: what the disk is. */
	identity: string;
	created: number;
}

const MAGIC = "SEGLOG\r\n";

export const seedOf = (uid: string): number => parseInt(uid.slice(0, 8), 16) >>> 0;

export const encodeSuper = (c: Codec, scratch: number, s: Super): Uint8Array => encodeSlot(c, scratch, MAGIC, s);
export const findSuper = (c: Codec, scratch: number, bytes: Uint8Array, known?: number): Found<Super> => findSlot(c, scratch, MAGIC, bytes, known);
export const writeSuper = (c: Codec, scratch: number, f: SyncFile, s: Super, done: (s: Super) => void = () => {}): Super => writeSlots(c, scratch, MAGIC, f, s, done);
export const settleSuper = (c: Codec, scratch: number, f: SyncFile, found: { slot: Super; both: boolean }): Super => settleSlots(c, scratch, MAGIC, f, found).slot;
