// SPDX-License-Identifier: 0BSD
// Run through checkpoint-cost.py. Measure a warm checkpoint and the time until durable.
import { closeSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [source, image, ranges, scratch] = process.argv.slice(2);
const moduleAt = file => import(pathToFileURL(resolve(source, file)));
const { SegDisk } = await moduleAt("disk.ts"), { nodeFiles } = await moduleAt("node-files.ts");
const dir = mkdtempSync(join(scratch, "store-"));
const disk = await SegDisk.open(nodeFiles(dir), { create: true });
try {
	await disk.format({ size: statSync(image).size });
	const block = Buffer.alloc(4096), zero = Buffer.alloc(4096), fd = openSync(image, "r");
	try {
		for (const [lo, hi] of JSON.parse(readFileSync(ranges, "utf8"))) {
			for (let at = lo; at < hi; at += block.length) {
				if (readSync(fd, block, 0, block.length, at) !== block.length) throw Error("short image read");
				if (!block.equals(zero)) await disk.write(at, [block]);
			}
		}
	} finally { closeSync(fd); }
	await disk.flush();
	let calls = 0, bytes = 0;
	for (const file of disk.keeper.files.ckpts) {
		const read = file.read.bind(file);
		file.read = (buf, opts) => {
			const n = read(buf, opts);
			calls++;
			bytes += n;
			return n;
		};
	}
	// Fill both slots before measuring. Each sample starts with a durable predecessor.
	for (let i = 0; i < 2; i++) {
		await disk.keeper.checkpoint();
		disk.keeper.secure();
	}
	const runs = [];
	for (let i = 0; i < 11; i++) {
		calls = bytes = 0;
		const start = performance.now();
		await disk.keeper.checkpoint();
		const published = performance.now();
		disk.keeper.secure();
		runs.push({ publishMs: published - start, durableMs: performance.now() - start, calls, bytes });
	}
	const median = key => runs.map(r => r[key]).sort((a, b) => a - b)[5];
	console.log(JSON.stringify({ source: basename(resolve(source, "..")), gib: disk.size / 2 ** 30,
		refs: disk.store.map.refs, liveBytes: disk.info().liveBytes, samples: runs.length,
		checkpointBytes: disk.keeper.ckpt.size, publishMs: median("publishMs"), durableMs: median("durableMs"),
		readCalls: median("calls"), readBytes: median("bytes") }));
} finally {
	disk.close();
	rmSync(dir, { recursive: true, force: true });
}
