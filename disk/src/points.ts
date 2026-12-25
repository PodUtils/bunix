// SPDX-License-Identifier: 0BSD
// The guest stands still while the machine saves or compares its disk points.
import { CorruptDiskError, type SyncFile } from "./backend.ts";
import { verifyCkpt } from "./ckpt.ts";
import type { SegDisk } from "./disk.ts";
import { BLOCK, CLUSTER, popcount } from "./format.ts";
import { newRefs } from "./map.ts";
import { gather } from "./moment.ts";
import { MAX_MAPS, RetainedMap } from "./retained.ts";

export const pointToken = (d: SegDisk, gen: number) => `seglog/1/${d.super.id}/${gen}`;

function check(d: SegDisk, file: SyncFile, id: number): void {
	if (!verifyCkpt(d.store, file, id)) throw new CorruptDiskError("cannot read the saved disk maps");
}

/** The RAM head may refer to this map only after its checkpoint is durable. */
export async function retain(d: SegDisk): Promise<string> {
	const k = d.keeper, { retained, map } = k.store, { gen } = d.super;
	const key = pointToken(d, gen);
	await k.urgent(() => {
		if (d.failed) throw d.failed;
		if (d.super.gen !== gen) throw new Error("the disk changed during the save");
		const added = !retained.has(gen);
		if (added && retained.size >= MAX_MAPS) throw new Error("no free disk point for the save");
		if (added) retained.set(gen, RetainedMap.copy(map));
		try {
			k.checkpointNow((file, id) => check(d, file, id));
		} catch (error) {
			if (added) retained.delete(gen);
			throw error;
		}
	});
	return key;
}

/** After the RAM head scan, normal checkpoint order protects the last two maps on disk. */
export function retire(d: SegDisk, roots: ReadonlySet<string>): void {
	const { retained } = d.store;
	for (const gen of retained.keys()) if (!roots.has(pointToken(d, gen))) retained.delete(gen);
}

/** A later generation may have written back the same bytes. Never replace a different block. */
export async function sameContents(d: SegDisk, gen: number, key: string): Promise<boolean> {
	const k = d.keeper, saved = k.store.retained.get(gen);
	if (!saved || key !== pointToken(d, gen) || d.failed) return false;
	const live = d.seal();
	k.holds++;
	try {
		const { map } = k.store, refs = newRefs();
		const a = new Uint8Array(CLUSTER), b = new Uint8Array(CLUSTER);
		// Check changed locations first. Read each shared record once before accepting a match.
		for (const shared of [false, true]) {
			let cluster = map.next(0);
			for (const { c, parts } of saved.parts()) {
				if (cluster !== c) return false;
				cluster = map.next(c + 1);
				const n = map.lookup(c, refs);
				const same = n === parts.length && parts.every(({ loc, len, mask }, i) => {
					const r = refs[n - 1 - i]!;
					return r.loc === loc && r.len === len && r.mask === mask;
				});
				if (same !== shared) continue;
				const mask = await gather(d, c, refs.slice(0, n), a);
				if (shared) continue;
				// The live cluster passed. Damage in the old copy rules out this save only.
				try {
					if (mask !== await gather(d, c, parts, b)) return false;
				} catch (error) {
					if (error instanceof CorruptDiskError) return false;
					throw error;
				}
				for (let i = popcount(mask) * BLOCK - 1; i >= 0; i--) if (a[i] !== b[i]) return false;
			}
			if (cluster !== -1) return false;
		}
		return d.point.gen === live.gen && !d.failed;
	} finally { k.holds--; }
}
