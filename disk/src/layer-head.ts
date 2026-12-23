// SPDX-License-Identifier: 0BSD
// The header of a layer (layer.ts): the file that is its base, and the size
// that the guest sees. It is a slot on the disk itself, behind all data.

import { CorruptDiskError } from "./backend.ts";
import { PAGE_CLUSTERS } from "./bits.ts";
import type { SegDisk } from "./disk.ts";
import { BLOCK, CLUSTER } from "./format.ts";
import { LAYER, SLOT, encodeSlot, findSlot, mustKnow, type Slot } from "./slots.ts";

/** Behind this byte the top has the header and the bits. The guest sees less than this. */
export const FAR = 2 ** 40, BITS = FAR + CLUSTER, PAGES = FAR / (PAGE_CLUSTERS * CLUSTER);
export const TOP = BITS + PAGES * BLOCK;
const MAGIC = "SEGLAYR\n";

export interface Head extends Slot {
	/** The id of the base. */
	base: string;
	/** A save is on its way to put this base in the place of the other one. Both have the content that the top needs. */
	next: string | null;
	/** Bytes that the guest sees. */
	size: number;
}

export const encodeHead = (d: SegDisk, h: Head): Uint8Array => encodeSlot(d.codec, d.codec.buffers[2]!, MAGIC, h);

/** The header on the top. A disk without a good one is an error. */
export async function headOf(top: SegDisk): Promise<Head> {
	if (!(top.super.refuse & LAYER)) throw new CorruptDiskError(`${top.name}: this disk has no base`);
	const bytes = new Uint8Array(SLOT);
	await top.read(FAR, [bytes]);
	const found = findSlot<Head>(top.codec, top.codec.buffers[2]!, MAGIC, bytes);
	if (found.state === "unsupported") mustKnow(`the header of the changes of ${top.name}`, found.version, found.refuse);
	if (found.state !== "ok") throw new CorruptDiskError(`${top.name}: the header of the changes is damaged`);
	return found.slot;
}
