// SPDX-License-Identifier: 0BSD
// Exercise the normal device timer with no guest requests after the flush.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { dataOf, BLOCK } from "../history.ts";
import { ModelDir } from "../model.ts";

const source = process.argv[2] ?? "disk/src";
const load = name => import(pathToFileURL(resolve(source, name)));
const { SegDevice } = await load("device.ts"), { SegDisk } = await load("disk.ts");
for (const mode of ["healthy", "once", "persistent"]) {
	const dir = new ModelDir(), limit = Promise.withResolvers();
	let errors = 0, flushes = 0, bodyWrites = 0, faults = 0;
	const disk = await SegDisk.open(dir.mount(), { create: true, onEvent(event) {
		if (event.type === "error" && ++errors === 8) limit.resolve();
	} });
	const dev = new SegDevice(disk);
	try {
		await disk.format({ size: 64 * 1024 ** 2 });
		// The default idle threshold is 8 MiB of log. Stay below the guest-write threshold.
		for (let k = 0; disk.store.sinceCkpt <= 8 * 1024 ** 2; k++) {
			await dev.write(k * 16 * BLOCK, [dataOf(1, k * 16, 16)]);
		}
		await dev.flush();
		assert.equal(disk.keeper.due, false);
		const f = disk.keeper.files.ckpts[1 - disk.keeper.ckpt.slot];
		const read = f.read.bind(f), flush = f.flush.bind(f), write = f.write.bind(f);
		f.read = (buf, opts) => {
			const n = read(buf, opts);
			if (opts.at === 4096 && n && (mode === "persistent" || mode === "once" && !faults)) {
				buf[0] ^= 1;
				faults++;
			}
			return n;
		};
		f.flush = () => { flushes++; flush(); };
		f.write = (buf, opts) => {
			if (opts.at >= 4096) bodyWrites++;
			return write(buf, opts);
		};
		await Promise.race([limit.promise, sleep(3000)]);
		console.log(JSON.stringify({ mode, faults, errors, bodyWrites, flushes }));
		assert.ok(bodyWrites > 0, "the idle checkpoint did not run");
		assert.ok(errors < 8, "eight failed idle checkpoints with no further guest request");
	} finally { dev.close(); }
}
