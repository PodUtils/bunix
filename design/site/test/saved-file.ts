// SPDX-License-Identifier: 0BSD
// A small, complete saved Linux with one allocated block.

import type { Source } from "../../../disk/src/moment.ts";
import { BLOCK } from "../../../disk/src/format.ts";
import { writeEnvelope, type About } from "../../../app/src/envelope.ts";
import { imageText } from "../../../app/src/machines.ts";

export async function savedFile(value: number, name = "linux.bunix"): Promise<File> {
	const about: About = {
		saved: 1, machine: { id: "a".repeat(32), created: 1, memoryMiB: 512 },
		system: "debian", image: "b".repeat(64), release: "c".repeat(64),
	};
	const source: Source = {
		async moment() {
			return {
				point: { id: about.machine.id, gen: 1 }, identity: imageText(about.image),
				size: 16 * BLOCK, blocks: 1, end() {},
				async *clusters() { yield { c: 0, mask: 1, data: new Uint8Array(BLOCK).fill(value) }; },
			};
		},
	};
	const parts: Uint8Array<ArrayBuffer>[] = [];
	await writeEnvelope({ write: async (b) => { parts.push(b.slice()); } }, about, source, []);
	return new File(parts, name);
}
