// SPDX-License-Identifier: 0BSD
// Changes parts of a disk as a newer program would, with a correct hash. It
// uses the byte positions from README.md, not the encoders of the sources.

import type { Codec } from "../src/codec.ts";
import { Store } from "../src/log.ts";
import { SLOT } from "../src/slots.ts";

/** The fixed words of a superblock slot, and its content as text. */
export interface SlotChange {
	version?: number;
	refuse?: number;
	ignore?: number;
	seq?: number;
	text?: string;
}

const c: Codec = Store.codec(), at = c.buffers[2]!;
const hash = (b: Uint8Array, seed: number): number => {
	c.u8.set(b, at);
	return c.hash(at, b.length, seed);
};

/** One slot with other fixed words. */
export function changeSlot(slot: Uint8Array, n: SlotChange): Uint8Array {
	const b = slot.slice(), dv = new DataView(b.buffer);
	if (n.version !== undefined) dv.setUint32(12, n.version, true);
	if (n.refuse !== undefined) dv.setUint32(16, n.refuse, true);
	if (n.ignore !== undefined) dv.setUint32(20, n.ignore, true);
	if (n.seq !== undefined) dv.setUint32(24, n.seq, true);
	if (n.text !== undefined) {
		const t = new TextEncoder().encode(n.text);
		b.fill(0, 64).set(t, 64);
		dv.setUint32(32, t.length, true);
	}
	dv.setUint32(8, hash(b.subarray(12), 0), true);
	return b;
}

export const slotOf = (sup: Uint8Array, i: number): Uint8Array => sup.slice(i * SLOT, (i + 1) * SLOT);
export const seqOf = (slot: Uint8Array): number => new DataView(slot.buffer, slot.byteOffset).getUint32(24, true);
export const textOf = (slot: Uint8Array): string => new TextDecoder().decode(slot.subarray(64, 64 + new DataView(slot.buffer, slot.byteOffset).getUint32(32, true)));

/** A superblock file with changes in its two slots; null: the slot stays as it is. */
export function changeSuper(sup: Uint8Array, a: SlotChange | null, b: SlotChange | null): Uint8Array {
	const out = sup.slice();
	[a, b].forEach((n, i) => { if (n) out.set(changeSlot(slotOf(sup, i), n), i * SLOT); });
	return out;
}

/** A checkpoint file with a different version or features. */
export function changeCkpt(file: Uint8Array, seed: number, n: { version?: number; refuse?: number }): Uint8Array {
	const b = file.slice(), dv = new DataView(b.buffer);
	if (n.version !== undefined) dv.setUint32(8, n.version, true);
	if (n.refuse !== undefined) dv.setUint32(12, n.refuse, true);
	dv.setUint32(0, hash(b.subarray(4, SLOT), seed), true);
	return b;
}

/** A record with a correct hash, of any type and codec. */
export function recordOf(r: { type: number; codec: number; epoch: number; seq: number; where?: number; mask?: number; length: number }, seed: number): Uint8Array {
	const b = new Uint8Array(32 + r.length), dv = new DataView(b.buffer);
	dv.setUint16(4, 0x4c53, true);
	b[6] = r.type;
	b[7] = r.codec;
	dv.setUint32(8, r.epoch, true);
	dv.setUint32(12, r.seq, true);
	dv.setUint16(18, r.mask ?? 0, true);
	dv.setUint32(20, r.length, true);
	dv.setUint32(24, r.where ?? 0, true);
	b.fill(0x5a, 32);
	dv.setUint32(0, hash(b.subarray(4), seed), true);
	return b;
}

/** Another byte in the middle of `b` at `i`. */
export function damaged(b: Uint8Array, ...i: number[]): Uint8Array {
	const out = b.slice();
	for (const k of i) out[k] = out[k]! ^ 0x5a;
	return out;
}
