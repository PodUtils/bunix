// SPDX-License-Identifier: 0BSD
// One start of a disk while the garbage collector runs all the time. The
// collector takes only the objects of its own thread, so it runs here.

import { openDisk } from "../../src/device.ts";
import { opfsFiles } from "../../src/opfs.ts";
import { diskDir } from "../../src/place.ts";
import { dataOf } from "../history.ts";

const gc = (globalThis as unknown as { gc: () => void }).gc;
let rounds = 0, stop = false, at = "the directory";

async function collect(): Promise<void> {
	while (!stop) {
		gc();
		rounds++;
		await new Promise((r) => setTimeout(r));
	}
}

async function main(): Promise<void> {
	void collect();
	const ref = { machine: "start" }, { dir } = await diskDir(ref, { create: true, place: "bucket" });
	at = "the disk";
	const { disk } = await openDisk(opfsFiles(dir, { flushWorker: "always", syncNames: false }), { ...ref, create: true, size: 16777216, segment: 1048576, batch: 8 }, {});
	at = "a flush";
	for (let i = 0; i < 4; i++) {
		await disk.write(0, [dataOf(1, 0, 16)]);
		await disk.flush();
	}
	at = "the end";
	await disk.stop();
	disk.close();
	stop = true;
	postMessage({ rounds });
}

// The test sees where a start stopped.
setTimeout(() => postMessage({ error: `no result in 15 s: ${at}` }), 15000);
main().catch((e) => postMessage({ error: String((e as Error).stack ?? e) }));
