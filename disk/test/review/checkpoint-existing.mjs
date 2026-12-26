// SPDX-License-Identifier: 0BSD
// Write a fixture with the parent revision. Open it with the candidate in a new process.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { BLOCK, dataOf } from "../history.ts";

const [phase, source, directory] = process.argv.slice(2);
const load = name => import(pathToFileURL(resolve(source, name)));
const { SegDisk } = await load("disk.ts"), { nodeFiles } = await load("node-files.ts");
const disk = await SegDisk.open(nodeFiles(directory), { create: phase === "write" });
try {
	if (phase === "write") {
		const { newRefs } = await load("map.ts");
		await disk.format({ size: 32 * BLOCK });
		await disk.write(0, [dataOf(1, 0, 1)]);
		await disk.keeper.checkpoint();
		const map = disk.store.map, old = newRefs();
		assert.equal(map.lookup(0, old), 1);
		await disk.write(0, [dataOf(2, 0, 1)]);
		await disk.flush();
		const lookup = map.lookup.bind(map);
		map.lookup = (k, refs) => {
			const count = lookup(k, refs);
			Object.assign(refs[0], old[0]);
			map.lookup = lookup;
			return count;
		};
		await disk.keeper.checkpoint();
		disk.keeper.secure();
		console.log("Parent published the planted older reference after the new write was flushed.");
	} else {
		const got = new Uint8Array(BLOCK);
		await disk.read(0, [got]);
		assert.deepEqual(got, dataOf(1, 0, 1));
		assert.equal(disk.recovery.fallback, false);
		await disk.keeper.checkpoint();
		console.log("Candidate opened the older value without fallback and accepted another checkpoint.");
	}
} finally { disk.close(); }
