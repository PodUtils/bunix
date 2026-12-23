// SPDX-License-Identifier: 0BSD
// Where a layer (layer.ts) keeps its header and its bits on the top, and what
// the header says.

import { CorruptDiskError } from "./backend.ts";
import { PAGE_CLUSTERS } from "./bits.ts";
import type { SegDisk } from "./disk.ts";
import { BLOCK, CLUSTER } from "./format.ts";
import { LAYER, SLOT, encodeSlot, findSlot, mustKnow, type Slot } from "./slots.ts";

const MAGIC = "SEGLAYR\n";
/** Behind this byte the top has the header and the bits. The guest sees less than this. */
export const FAR = 2 ** 40, BITS = FAR + CLUSTER, PAGES = FAR / (PAGE_CLUSTERS * CLUSTER);
export const TOP = BITS + PAGES * BLOCK;

export interface Head extends Slot {
	/** The id of the base. */
	base: string;
	/** A save is on its way to put this base in the place of the other one. Both have the content that the top needs. */
	next: string | null;
	/** Bytes that the guest sees. */
	size: number;
}

export const encodeHead = (d: SegDisk, h: Head): Uint8Array => encodeSlot(d.codec, d.codec.buffers[2]!, MAGIC, h);

/** The header on the top. */
export async function headOf(top: SegDisk): Promise<Head> {
	if (!(top.super.refuse & LAYER)) throw new CorruptDiskError(`${top.name}: this disk has no base`);
	const bytes = new Uint8Array(SLOT);
	await top.read(FAR, [bytes]);
	const found = findSlot<Head>(top.codec, top.codec.buffers[2]!, MAGIC, bytes);
	if (found.state === "unsupported") mustKnow(`the header of the changes of ${top.name}`, found.version, found.refuse);
	if (found.state !== "ok") throw new CorruptDiskError(`${top.name}: the header of the changes is damaged`);
	return found.slot;
}
