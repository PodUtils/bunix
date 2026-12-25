// SPDX-License-Identifier: 0BSD
// Run through checkpoint-cost.py. Measure a warm checkpoint and the time until durable.
import { closeSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { sample } from "./checkpoint-sample.mjs";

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
	console.log(JSON.stringify({ backend: "native", source: source === "disk/src" ? "candidate" : "parent", ...await sample(disk) }));
} finally {
	disk.close();
	rmSync(dir, { recursive: true, force: true });
}
