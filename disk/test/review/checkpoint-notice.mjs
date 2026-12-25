// SPDX-License-Identifier: 0BSD
import { ControlServer, DiskControl } from "../../src/control.ts";
import { SegDevice } from "../../src/device.ts";
import { SegDisk } from "../../src/disk.ts";
import { opfsFiles } from "../../src/opfs.ts";
import { BLOCK, dataOf } from "../history.ts";

const ref = { machine: "checkpoint-review" };
const check = (ok, why) => { if (!ok) throw new Error(why); };

async function worker() {
	const server = new ControlServer(ref), root = await navigator.storage.getDirectory();
	const disk = await SegDisk.open(opfsFiles(await root.getDirectoryHandle("disk", { create: true })),
		{ create: true, ckptBytes: 16384, onEvent: server.onEvent });
	await disk.format({ size: 256 * BLOCK });
	const dev = new SegDevice(disk);
	server.attach(dev);
	await disk.write(0, [dataOf(1, 0, 8)]);
	await disk.flush();
	const f = disk.keeper.files.ckpts[1 - disk.keeper.ckpt.slot], read = f.read.bind(f);
	f.read = (buf, opts) => {
		const n = read(buf, opts);
		if (opts.at === 4096 && n) buf[0] ^= 1;
		return n;
	};
	await disk.maintain(true);
	check(!disk.failed && !disk.keeper.due, "wrong checkpoint path");
	const next = dataOf(2, 0, 1);
	await disk.write(0, [next]);
	await disk.flush();
	const got = new Uint8Array(BLOCK);
	await disk.read(0, [got]);
	check(got.every((v, i) => v === next[i]), "flushed write is missing");
	self.onmessage = () => { f.read = read; self.postMessage("restored"); };
	self.postMessage("written");
}

if (typeof document === "undefined") {
	worker().catch(e => self.postMessage({ error: String(e.stack) }));
}

export async function run() {
	const disk = new DiskControl(ref), notice = Promise.withResolvers(), msg = Promise.withResolvers();
	disk.onReport = e => { if (e.type === "error") notice.resolve(e.message); };
	const w = new Worker(import.meta.url, { type: "module" });
	w.onmessage = e => e.data.error ? msg.reject(new Error(e.data.error)) : msg.resolve(e.data);
	w.onerror = e => msg.reject(new Error(e.message));
	try {
		check(await msg.promise === "written", "guest write did not finish");
		const error = await notice.promise;
		check(error.includes("checkpoint"), error);
		const dest = await (await navigator.storage.getDirectory()).getFileHandle("saved.pack", { create: true });
		const failed = await disk.export(dest).then(() => "", e => e.message);
		check(failed.includes("checkpoint"), "export did not report the failed checkpoint");
		const restored = Promise.withResolvers();
		w.onmessage = e => restored.resolve(e.data);
		w.postMessage("restore reads");
		check(await restored.promise === "restored", "reads did not recover");
		// Use a fresh destination to isolate recovery of the checkpoint read.
		const fresh = await (await navigator.storage.getDirectory()).getFileHandle("retry.pack", { create: true });
		await disk.export(fresh);
		const bytes = (await fresh.getFile()).size;
		check(bytes > 0, "empty retry");
		return { errorAtPage: error, laterGuestWriteFlushed: true, failedExport: failed, retryBytes: bytes };
	} finally { disk.close(); w.terminate(); }
}
