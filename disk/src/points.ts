// SPDX-License-Identifier: 0BSD
// The guest stands still while the machine saves or compares its disk points.
import { CorruptDiskError } from "./backend.ts";
import { loadCkpt, readCkptHead } from "./ckpt.ts";
import type { SegDisk } from "./disk.ts";
import { CLUSTER } from "./format.ts";
import { Store } from "./log.ts";
import { gather } from "./moment.ts";
import { MAX_MAPS, RetainedMap } from "./retained.ts";
import { Segments } from "./segments.ts";

const token = (d: SegDisk, gen: number) => `seglog/1/${d.super.id}/${gen}`;

function check(d: SegDisk): void {
	const { store: s, files, ckpt } = d.keeper;
	const file = files.ckpts[ckpt.slot]!;
	const head = readCkptHead(s.c, s.io, file, s.seed, s.super.uid);
	const copy = new Store(new Segments(d.be, s.segs.opts), s.c, s.super, s.superFile);
	if (head?.id !== ckpt.id || !loadCkpt(copy, file, head) || copy.retained.size !== s.retained.size) {
		throw new CorruptDiskError("cannot read the saved disk maps");
	}
	for (const [gen, map] of s.retained) {
		const words = copy.retained.get(gen)?.words;
		if (words?.length !== map.words.length || !words.every((word, i) => word === map.words[i])) {
			throw new CorruptDiskError("a saved disk map changed");
		}
	}
}

/** The RAM head may refer to this map only after its checkpoint is durable. */
export async function retain(d: SegDisk): Promise<string> {
	const k = d.keeper, { retained, map } = k.store, { gen } = d.super;
	const key = token(d, gen);
	await k.urgent(() => {
		if (d.failed) throw d.failed;
		if (d.super.gen !== gen) throw new Error("the disk changed during the save");
		const added = !retained.has(gen);
		if (added && retained.size >= MAX_MAPS) throw new Error("no free disk point for the save");
		if (added) retained.set(gen, RetainedMap.copy(map));
		try {
			k.checkpointNow();
			k.secure();
			check(d);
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
	for (const gen of retained.keys()) if (!roots.has(token(d, gen))) retained.delete(gen);
}

/** A later generation may have written back the same bytes. Never replace a different block. */
export async function sameContents(d: SegDisk, gen: number, key: string): Promise<boolean> {
	const k = d.keeper, saved = k.store.retained.get(gen);
	if (!saved || key !== token(d, gen) || d.failed) return false;
	const live = d.seal();
	k.holds++;
	try {
		const now = RetainedMap.copy(k.store.map).parts();
		const a = new Uint8Array(CLUSTER), b = new Uint8Array(CLUSTER);
		for (const { c, parts } of saved.parts()) {
			const next = now.next();
			if (next.done || next.value.c !== c) return false;
			const mask = await gather(d, c, parts, a);
			if (mask !== await gather(d, c, next.value.parts, b)) return false;
			if (!a.every((byte, i) => b[i] === byte)) return false;
		}
		return now.next().done === true && d.point.gen === live.gen && !d.failed;
	} finally { k.holds--; }
}
