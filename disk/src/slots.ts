// SPDX-License-Identifier: 0BSD
// Small files that say what the other files are: `super` (super.ts) and
// `current` (home.ts). Each has two slots of 4096 bytes. The first 64 bytes
// of a slot are the same in EACH version of the format, now and later:
//
//    0 8 bytes  magic
//    8 u32 hash     XXH32 of the bytes 12 to 4095, seed 0
//   12 u32 version
//   16 u32 refuse   features that a program must know, or it does not open the disk
//   20 u32 ignore   features that a program can ignore: the disk stays correct without them
//   24 u32 seq low  the slot with the largest number is the current one
//   28 u32 seq high
//   32 u32 length   of the content, which is JSON in version 1
//   36 zeros        an old program writes zeros here again
//
// Two rules keep an old program away from a newer disk:
//
//   1. A reader selects the newest slot with a correct hash first, and only
//      then reads its version. If it does not know the version or a feature
//      in `refuse`, it writes nothing.
//   2. A change is durable in both slots before anything on the disk depends
//      on it. So one damaged slot never brings an old state back, and a
//      program that changes the format changes both slots first. This is also
//      the rule for a part that is not in this file, as the header of a
//      layer: its new version needs a bit in `refuse` of the superblock.
//   3. A start makes the newest slot durable before it shows the content or
//      writes the other slot (settleSlots()).

import { UnsupportedDiskError, isFull, writeFully, type SyncFile } from "./backend.ts";
import type { Codec } from "./codec.ts";

export const VERSION = 1;
/** The bits of `refuse` that each part of this program knows. */
const KNOWN = 0;
/**
 * In `refuse` of a superblock: the disk has only the changes to a base in
 * another place (layer.ts). The content is encrypted: no program does this
 * yet, but the bit has its meaning now, so that each one can say why it
 * refuses such a disk.
 */
export const LAYER = 1, ENCRYPTED = 2;

export const SLOT = 4096;
const HEAD = 64;

/** The numbers of a slot. Its content has more keys. */
export interface Slot {
	seq: number;
	refuse: number;
	ignore: number;
}

/** An error if this program does not know the version or the features of a part of the disk. */
export function mustKnow(what: string, version: number, refuse: number, known = KNOWN): void {
	if (version === VERSION && refuse & ~known & ENCRYPTED) throw new UnsupportedDiskError(`${what} is encrypted and`, version, refuse);
	if (version !== VERSION || refuse & ~known) throw new UnsupportedDiskError(what, version, refuse);
}

/** One slot. */
export function encodeSlot(c: Codec, scratch: number, magic: string, s: Slot): Uint8Array {
	const { seq, refuse, ignore, ...rest } = s, json = new TextEncoder().encode(JSON.stringify(rest));
	if (json.length > SLOT - HEAD) throw new Error("the content is too large for a slot");
	const out = new Uint8Array(SLOT), dv = new DataView(out.buffer);
	for (let i = 0; i < 8; i++) out[i] = magic.charCodeAt(i);
	[VERSION, refuse, ignore, seq >>> 0, Math.floor(seq / 0x100000000), json.length].forEach((v, i) => dv.setUint32(12 + 4 * i, v, true));
	out.set(json, HEAD);
	c.u8.set(out, scratch);
	dv.setUint32(8, c.hash(scratch + 12, SLOT - 12, 0), true);
	return out;
}

/**
 * The newest correct slot. `none`: no slot is correct. Without `both`, the
 * other slot says something else: a write stopped between the two. In each
 * case the host can have the newest one in its cache only: see settleSlots().
 */
export type Found<S extends Slot> = { state: "ok"; slot: S; both: boolean } | { state: "unsupported"; version: number; refuse: number } | { state: "none" };

export function findSlot<S extends Slot>(c: Codec, scratch: number, magic: string, bytes: Uint8Array, known = KNOWN): Found<S> {
	const good: Uint8Array[] = [];
	let best: DataView | null = null, seq = -1;
	for (let at = 0; at + SLOT <= bytes.length; at += SLOT) {
		const s = bytes.slice(at, at + SLOT), dv = new DataView(s.buffer);
		if ([...magic].some((ch, i) => s[i] !== ch.charCodeAt(0))) continue;
		c.u8.set(s, scratch);
		if (c.hash(scratch + 12, SLOT - 12, 0) !== dv.getUint32(8, true)) continue;
		good.push(s);
		const n = dv.getUint32(24, true) + dv.getUint32(28, true) * 0x100000000;
		if (n <= seq) continue;
		seq = n;
		best = dv;
	}
	if (!best) return { state: "none" };
	const version = best.getUint32(12, true), refuse = best.getUint32(16, true);
	if (version !== VERSION || refuse & ~known) return { state: "unsupported", version, refuse };
	const json = new Uint8Array(best.buffer, HEAD, best.getUint32(32, true));
	// All but the hash and the number.
	const both = good.length === 2 && good[0]!.every((x, i) => i >= 8 && i < 12 || i >= 24 && i < 32 || x === good[1]![i]);
	// Keys that this program does not know stay in the object, and thus on the disk.
	return { state: "ok", both, slot: { ...JSON.parse(new TextDecoder().decode(json)), seq, refuse, ignore: best.getUint32(20, true) } };
}

/**
 * Write to both slots, one after the other, each durable. `done` gets the
 * content with its new number after each of them. The caller must keep it
 * then, also if the second write fails: the next change starts from it. So a
 * write never goes over the only slot that is good, and a cut can tear it.
 */
export function writeSlots<S extends Slot>(c: Codec, scratch: number, magic: string, f: SyncFile, s: S, done: (s: S) => void): S {
	let next = s;
	for (let i = 0; i < 2; i++) {
		next = { ...next, seq: next.seq + 1 };
		writeFully(f, encodeSlot(c, scratch, magic, next), (next.seq & 1) * SLOT);
		f.flush();
		done(next);
	}
	return next;
}

/**
 * For a start, before anything depends on the content: make the newest slot
 * durable, then give the other one the same content. The flush comes first,
 * also when both slots are the same: two sessions can have ended between a
 * write and its flush, one after the other, and then the medium has neither
 * slot. If the host takes no write, the other slot stays as it is (`both` is
 * false), because the disk must open. The next start tries again.
 */
export function settleSlots<S extends Slot>(c: Codec, scratch: number, magic: string, f: SyncFile, found: { slot: S; both: boolean }): { slot: S; both: boolean } {
	f.flush();
	if (found.both) return found;
	const slot = { ...found.slot, seq: found.slot.seq + 1 };
	try {
		writeFully(f, encodeSlot(c, scratch, magic, slot), (slot.seq & 1) * SLOT);
		f.flush();
	} catch (e) {
		if (!isFull(e)) throw e;
		return found;
	}
	return { slot, both: true };
}
