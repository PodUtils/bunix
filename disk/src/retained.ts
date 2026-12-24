// SPDX-License-Identifier: 0BSD
// Disk maps of saved machines. The live map and these maps share immutable records.
import { UNIT_BITS } from "./format.ts";
import { newRefs, type BlockMap } from "./map.ts";
import type { Part } from "./moment.ts";

/** One entry has the same three words as a checkpoint reference. */
export class RetainedMap {
	readonly words: Uint32Array;
	readonly segments = new Set<number>();
	#used = 0;

	constructor(refs: number) {
		this.words = new Uint32Array(refs * 3);
	}

	static copy(map: BlockMap): RetainedMap {
		const out = new RetainedMap(map.refs), refs = newRefs();
		for (let c = map.next(0); c >= 0; c = map.next(c + 1)) {
			for (let i = map.lookup(c, refs) - 1; i >= 0; i--) {
				const { loc, len, mask } = refs[i]!;
				out.add(c, loc, (mask << 16 | len) >>> 0);
			}
		}
		return out;
	}

	add(c: number, loc: number, bits: number): void {
		this.words[this.#used++] = c;
		this.words[this.#used++] = loc;
		this.words[this.#used++] = bits;
		this.segments.add(loc >>> UNIT_BITS);
	}

	*parts(): Generator<{ c: number; parts: Part[] }> {
		const a = this.words;
		for (let i = 0; i < a.length;) {
			const c = a[i]!, parts: Part[] = [];
			while (i < a.length && a[i] === c) {
				const bits = a[i + 2]!;
				parts.push({ loc: a[i + 1]!, len: bits & 65535, mask: bits >>> 16 });
				i += 3;
			}
			yield { c, parts };
		}
	}
}

/** Four RAM slots and one new point. A failed save can leave an orphan. */
export const MAX_MAPS = 5;
