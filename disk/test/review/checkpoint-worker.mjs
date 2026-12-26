// SPDX-License-Identifier: 0BSD
import { SegDisk } from "../../src/disk.ts";
import { opfsFiles } from "../../src/opfs.ts";
import { sample } from "./checkpoint-sample.mjs";

async function run() {
	const { size, ranges } = await (await fetch("/api/setup")).json();
	const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("disk", { create: true });
	const disk = await SegDisk.open(opfsFiles(dir), { create: true });
	try {
		await disk.format({ size });
		for (const [lo, hi] of ranges) {
			for (let at = lo; at < hi; at += 1048576) {
				const length = Math.min(hi - at, 1048576);
				const response = await fetch(`/api/bytes?at=${at}&length=${length}`);
				const bytes = new Uint8Array(await response.arrayBuffer());
				if (!response.ok || bytes.length !== length) throw new Error("short image read");
				for (let off = 0; off < length; off += 4096) {
					const block = bytes.subarray(off, off + 4096);
					if (block.some(v => v !== 0)) await disk.write(at + off, [block]);
				}
			}
		}
		await disk.flush();
		return { browser: navigator.userAgent, ...await sample(disk) };
	} finally { disk.close(); }
}

run().then(result => fetch("/api/pass", { method: "POST", body: JSON.stringify(result) }),
	error => fetch("/api/fail", { method: "POST", body: String(error.stack) }));
