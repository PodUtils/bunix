// SPDX-License-Identifier: 0BSD
import { SegDevice } from "../../src/device.ts";
import { SegDisk } from "../../src/disk.ts";
import { opfsFiles } from "../../src/opfs.ts";
import { BLOCK, dataOf } from "../history.ts";

async function run(mode) {
	const root = await navigator.storage.getDirectory();
	const dir = await root.getDirectoryHandle(mode, { create: true });
	let errors = 0, faults = 0, writes = 0, flushes = 0;
	const limit = Promise.withResolvers();
	const disk = await SegDisk.open(opfsFiles(dir), { create: true, onEvent(event) {
		if (event.type === "error" && ++errors === 8) limit.resolve();
	} });
	await disk.format({ size: 64 * 1024 ** 2 });
	const device = new SegDevice(disk);
	let timer;
	try {
		for (let k = 0; disk.store.sinceCkpt <= 8 * 1024 ** 2; k++) {
			await device.write(k * 16 * BLOCK, [dataOf(1, k * 16, 16)]);
		}
		await device.flush();
		if (disk.keeper.due) throw Error("guest write threshold reached");
		const file = disk.keeper.files.ckpts[1 - disk.keeper.ckpt.slot];
		const read = file.read.bind(file), write = file.write.bind(file), flush = file.flush.bind(file);
		file.read = (buf, opts) => {
			const n = read(buf, opts);
			if (opts.at === 4096 && n && (mode === "persistent" || mode === "once" && faults === 0)) {
				buf[0] ^= 1;
				faults++;
			}
			return n;
		};
		file.write = (buf, opts) => {
			if (opts.at >= 4096) writes++;
			return write(buf, opts);
		};
		file.flush = () => { flushes++; flush(); };
		timer = setTimeout(limit.resolve, 4000);
		await limit.promise;
		if (!writes || (mode !== "healthy" && !faults)) throw Error("idle checkpoint was not exercised");
		return { mode, writes, flushes, errors, faults };
	} finally { clearTimeout(timer); device.close(); }
}

try {
	for (const mode of ["healthy", "once", "persistent"]) {
		const row = await run(mode);
		const response = await fetch("/api/sample", { method: "POST", body: JSON.stringify(row) });
		if (!response.ok) throw Error("could not record trial result");
		if (row.errors >= 8) throw Error("eight failed idle checkpoints without a new guest request");
	}
	await fetch("/api/pass", { method: "POST", body: "idle checkpoint retries stayed bounded" });
} catch (e) {
	await fetch("/api/fail", { method: "POST", body: String(e.message) });
}
