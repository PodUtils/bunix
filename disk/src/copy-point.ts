// SPDX-License-Identifier: 0BSD
// A separate disk for the programs of an older save. Never change the live disk.
import { DiskExistsError } from "./backend.ts";
import type { DeviceState } from "./device.ts";
import type { SegDisk } from "./disk.ts";
import { BLOCK, CLUSTER, CLUSTER_BLOCKS } from "./format.ts";
import { headOf } from "./layer-head.ts";
import { gather } from "./moment.ts";
import { pointToken } from "./points.ts";
import { LAYER } from "./slots.ts";

/**
 * Hold both disks open with no guest I/O. Give each drive a private, empty
 * destination. For a layer, copy its top and open it with its original base.
 * Publish the new machine only after all drives and RAM pass the normal checks.
 */
export async function copyPoint(source: SegDisk, saved: Readonly<DeviceState>, target: SegDisk, machine: string): Promise<void> {
	if (target.complete) throw new DiskExistsError("a saved point needs a new disk");
	if (source.failed) throw source.failed;
	const k = source.keeper, s = source.super;
	// Until its first write, an imported disk reports the point of its parent.
	const gen = saved.point === pointToken(source, 0) ? 0 : saved.gen;
	const parent = gen === 0 && s.parent ? s.parent : { id: s.id, gen };
	const map = k.store.retained.get(gen);
	if (!map || saved.point !== pointToken(source, gen) || parent.gen !== saved.gen) throw new Error("the saved disk point is missing");
	const check = (size: number) => {
		if (saved.identity !== `seglog ${parent.id} ${size}`) throw new Error("the saved disk has another identity or size");
	};
	if (!(s.refuse & LAYER)) check(s.size);
	k.holds++;
	try {
		const buf = new Uint8Array(CLUSTER);
		await target.format({ size: s.size, identity: s.identity, segment: s.segment, refuse: s.refuse, parent, machine, async fill() {
			for (const { c, parts } of map.parts()) {
				const mask = await gather(source, c, parts, buf);
				// Keep holes. A missing block in a layer can refer to its base.
				for (let b = 0, at = 0; b < CLUSTER_BLOCKS;) {
					if (!(mask & (1 << b))) { b++; continue; }
					let end = b + 1;
					while (end < CLUSTER_BLOCKS && mask & (1 << end)) end++;
					const next = at + (end - b) * BLOCK;
					await target.write(c * CLUSTER + b * BLOCK, [buf.subarray(at, next)]);
					b = end;
					at = next;
				}
			}
			if (s.refuse & LAYER) check((await headOf(target)).size);
		} });
	} finally { k.holds--; }
}
