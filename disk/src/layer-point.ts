// SPDX-License-Identifier: 0BSD
import { CorruptDiskError } from "./backend.ts";
import { Bits } from "./bits.ts";
import { BLOCK, CLUSTER, CLUSTER_BLOCKS, popcount } from "./format.ts";
import type { LayerDisk } from "./layer.ts";
import { BITS, FAR } from "./layer-head.ts";
import { newRefs } from "./map.ts";
import { gather, type Part } from "./moment.ts";
import type { RetainedMap } from "./retained.ts";

const empty = new Uint8Array(BLOCK);

function block(data: Uint8Array, mask: number, bit: number): Uint8Array {
	if (!(mask & bit)) return empty;
	const at = popcount(mask & (bit - 1)) * BLOCK;
	return data.subarray(at, at + BLOCK);
}

function equal(a: Uint8Array, b: Uint8Array): boolean {
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
	return true;
}

/** Compare the two overlays on the same immutable base. The caller holds the segments. */
export async function sameLayer(layer: LayerDisk, saved: RetainedMap): Promise<boolean> {
	const { top, recoveryBase: base } = layer;
	if (!base) return false;
	const cut = new Bits(), refs = newRefs();
	const live = new Uint8Array(CLUSTER), old = new Uint8Array(CLUSTER);
	async function readOld(c: number, parts: Part[]): Promise<number> {
		try { return await gather(top, c, parts, old); }
		catch (e) {
			if (e instanceof CorruptDiskError) return -1;
			throw e;
		}
	}

	// The header binds the saved map to this base. Read its private bitmap before its data.
	await top.read(FAR, [live.subarray(0, BLOCK)]);
	let header = false;
	for (const { c, parts } of saved.parts()) {
		if (c < FAR / CLUSTER) continue;
		const mask = await readOld(c, parts);
		if (mask < 0) return false;
		if (c === FAR / CLUSTER) {
			if (mask !== 1) return false;
			if (!equal(old.subarray(0, BLOCK), live)) return false;
			header = true;
		} else {
			for (let b = 0; b < CLUSTER_BLOCKS; b++) if (mask & (1 << b)) {
				const p = (c * CLUSTER - BITS) / BLOCK + b;
				cut.load(p, block(old, mask, 1 << b).slice());
			}
		}
	}
	if (!header) return false;

	const map = top.store.map, rows = saved.parts();
	let row = rows.next(), next = map.next(0), baseAt = base.next(0);
	while (true) {
		const c = Math.min(row.done ? Infinity : row.value.c, next < 0 ? Infinity : next, baseAt < 0 ? Infinity : baseAt);
		if (c * CLUSTER >= layer.size) return layer.recoveryBase === base;
		const parts = !row.done && row.value.c === c ? row.value.parts : [];
		if (parts.length) row = rows.next();
		const n = next === c ? map.lookup(c, refs) : 0;
		if (next === c) next = map.next(c + 1);
		if (baseAt === c) baseAt = base.next(c + 1);
		const baseMask = base.mask(c), fromOldBase = baseMask & ~cut.get(c), fromBase = layer.baseBlocks(c);
		if (!parts.length && !n && fromOldBase === fromBase) continue;
		const liveMask = await gather(top, c, refs.slice(0, n), live);
		if (fromBase === fromOldBase && parts.length === n && parts.every((p, i) => {
			const r = refs[n - 1 - i]!;
			return p.loc === r.loc && p.len === r.len && p.mask === r.mask;
		})) continue;
		const oldMask = await readOld(c, parts);
		if (oldMask < 0) return false;
		const compare = (file: Uint8Array) => {
			for (let b = 0; b < CLUSTER_BLOCKS && c * CLUSTER + b * BLOCK < layer.size; b++) {
				const bit = 1 << b;
				if (fromBase & fromOldBase & bit) continue;
				const a = fromBase & bit ? block(file, baseMask, bit) : block(live, liveMask, bit);
				const z = fromOldBase & bit ? block(file, baseMask, bit) : block(old, oldMask, bit);
				if (a !== z && !equal(a, z)) return false;
			}
			return true;
		};
		if (fromBase === fromOldBase) {
			if (!compare(empty)) return false;
		} else {
			let match = false;
			await base.load(c, data => { match = compare(data); });
			if (!match) return false;
		}
	}
}
