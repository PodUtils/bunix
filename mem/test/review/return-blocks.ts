// SPDX-License-Identifier: 0BSD
import { SegDevice } from "../../../disk/src/device.ts";
import { BLOCK, CLUSTER, CLUSTER_BLOCKS } from "../../../disk/src/format.ts";
import { gather } from "../../../disk/src/moment.ts";
import { pointToken } from "../../../disk/src/points.ts";
import { LAYER } from "../../../disk/src/slots.ts";
import type { SnapMeta } from "../../src/guard.ts";

/** Compare the retained and live bytes of a flat test disk while the guest is frozen. */
export function traceReturnBlocks(flushed?: (disk: SegDevice, at: number) => boolean) {
	const devices = new Map<string, SegDevice>();
	const retain = SegDevice.prototype.retainSnapshotPoint;
	SegDevice.prototype.retainSnapshotPoint = async function (state) {
		const key = await retain.call(this, state);
		devices.set(key, this);
		return key;
	};
	return async (previous: SnapMeta | null, next: SnapMeta) => {
		let equalClusters = 0, compared = false;
		for (const [i, state] of next.disks.entries()) {
			const old = previous?.disks[i], device = state.point && devices.get(state.point);
			if (!old?.point || !device || old.gen === state.gen) continue;
			const disk = device.disk;
			if (old.identity !== state.identity || !disk.store || disk.super.refuse & LAYER) continue;
			const gen = old.point === pointToken(disk, 0) ? 0 : old.gen;
			const saved = disk.store.retained.get(gen);
			if (!saved || old.point !== pointToken(disk, gen)) continue;
			const blocks = new Uint8Array(CLUSTER), live = new Uint8Array(CLUSTER);
			const before = new Map(Array.from(saved.parts(), x => [x.c, x.parts]));
			compared = true;
			const clusters = new Set(before.keys());
			const map = disk.store.map;
			for (let c = map.next(0); c >= 0; c = map.next(c + 1)) clusters.add(c);
			for (const c of clusters) {
				const mask = await gather(disk, c, before.get(c) ?? [], blocks);
				const offset = c * CLUSTER, size = Math.min(CLUSTER, disk.size - offset);
				await disk.read(offset, [live.subarray(0, size)]);
				let at = 0;
				for (let b = 0; b < CLUSTER_BLOCKS && b * BLOCK < size; b++) {
					const present = mask & (1 << b);
					for (let j = 0; j < Math.min(BLOCK, size - b * BLOCK); j++) {
						if ((present ? blocks[at + j] : 0) !== live[b * BLOCK + j]) {
							const differentByteAt = offset + b * BLOCK + j;
							if (!flushed) return { disk: i, differentByteAt };
							if (flushed(device, differentByteAt)) return {
								disk: i, differentByteAt, guestFlush: true, oldGen: gen, newGen: disk.super.gen,
							};
						}
					}
					if (present) at += BLOCK;
				}
			}
			equalClusters += clusters.size;
		}
		return flushed ? { compared, guestFlush: false } : { compared, equalClusters };
	};
}
