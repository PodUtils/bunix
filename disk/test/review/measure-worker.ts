// SPDX-License-Identifier: 0BSD
import { SegDisk } from "../../src/disk.ts";
import { opfsFiles } from "../../src/opfs.ts";
import { BLOCK, dataOf, changesIn } from "../history.ts";

async function measure() {
	const root = await navigator.storage.getDirectory();
	const directory = await root.getDirectoryHandle("drive", { create: true });
	const open = (create = false) => SegDisk.open(opfsFiles(directory), { create, ckptBytes: 4 * 1048576 });
	const d = await open(true);
	await d.format({ size: 64 * 1048576 });
	const blocks = 8192, buffers = [];
	for (let i = 0; i < blocks; i += 16) buffers.push(dataOf(1, i, 16));
	const start = performance.now();
	for (let i = 0; i < buffers.length; i++) await d.write(i * 16 * BLOCK, [buffers[i]!]);
	await d.flush();
	const writeMiBs = blocks * BLOCK / 1048576 * 1000 / (performance.now() - start);
	await d.keeper.checkpoint();
	const checkpoints = d.info().checkpoint!;
	const at = performance.now();
	for (let i = 0; i < 32; i++) await d.keeper.checkpoint();
	const checkpointMs = (performance.now() - at) / 32;
	if (d.info().checkpoint !== checkpoints + 32) throw new Error("checkpoint count");
	await d.stop();
	const reopen = performance.now();
	const again = await open(), got = new Uint8Array(BLOCK);
	await again.read(0, [got]);
	const diskStartMs = performance.now() - reopen;
	if (!changesIn(got).every(x => x === 1)) throw new Error("disk content");
	await again.stop();
	return { writeMiBs, checkpointMs, diskStartMs, browser: navigator.userAgent };
}
try {
	await fetch("/api/pass", { method: "POST", body: JSON.stringify(await measure()) });
} catch (e) {
	await fetch("/api/fail", { method: "POST", body: String(e) });
}
