// SPDX-License-Identifier: 0BSD
// A real Linux guest (unkernel with its Debian image) that has this disk as
// its data disk. The kernel runs in this worker, so the disk is given as an
// object. guest.ts says what to do and keeps the record of it.

import type { SegDisk } from "../../src/disk.ts";
import { openDisk, stageImport, switchDisk } from "../../src/home.ts";
import { exportDisk } from "../../src/image.ts";
import { diskHome } from "../../src/place.ts";
import { seglogDisk } from "../../src/unkernel.ts";

/** What guest.ts asks for. */
export interface Task {
	size: number;
	/** The first session: make the disk from the image of the server. */
	make: boolean;
	/** Run in the guest before the load; it must print `ok N`. */
	check: string;
	/** Files are written from this number on; 0: run `last` and stop the guest cleanly. */
	first: number;
	write: string;
	last: string;
	/** Export the disk while `last` runs. */
	live: boolean;
}

const REF = { machine: "guest" }, query = location.search;
const post = async (path: string, body: BodyInit = ""): Promise<any> => (await fetch(`/api/${path}${query}`, { method: "POST", body })).json();

/** Send the content of the disk to the server, without the parts that are empty. The result is the bytes that the guest wrote during this. */
async function sendImage(d: SegDisk): Promise<number> {
	let at = 0, before = 0;
	const reader = exportDisk(d, { format: "raw", onPoint: () => { before = d.info().guestBytes!; } }).getReader();
	for (;;) {
		const { value, done } = await reader.read();
		if (done) return d.info().guestBytes! - before;
		if (value.some((x) => x)) await fetch(`/api/image${query}&at=${at}`, { method: "POST", body: value });
		at += value.length;
	}
}

async function main(): Promise<void> {
	const task = await post("task") as Task;
	if (task.make) {
		const home = await diskHome(REF, { create: true }), image = await fetch("/api/new");
		await switchDisk(home, REF, (await stageImport(home, REF, image.body!, { size: task.size, raw: Number(image.headers.get("content-length")), identity: "guest" })).dir);
	} else {
		const { disk: d } = await openDisk(await diskHome(REF), { ...REF, size: 0 });
		await sendImage(d);
		await d.stop();
		await post("sent");
	}
	const disk = await seglogDisk({ kind: "seglog", ...REF, size: task.size, identity: "guest" }, { index: 0, onDiskError: (_, e) => post("error", String(e)) });
	const dist = "/dist/web.mjs", { createKernel } = await import(dist);
	await post("boot");
	const vm = await createKernel({ distro: "/distros/debian.erofs", disks: [disk], memoryMiB: 512 });
	const decoder = new TextDecoder();
	vm.onOutput((b: Uint8Array) => { void post("console", decoder.decode(b, { stream: true })); });
	const run = async (script: string, ...args: string[]): Promise<string> => {
		const r = await vm.exec("bash", ["-c", script, "test", ...args], { user: "root", timeout: 90000 });
		if (r.exitCode !== 0) throw new Error(`exit code ${r.exitCode}: ${r.stdout}\n${r.stderr}`);
		return r.stdout;
	};
	await post("checked", await run(task.check));
	if (task.first) {
		for (let i = task.first; ; i++) {
			// The guest's sync is complete only after the flush of the disk is complete.
			await run(task.write, String(i));
			await post("synced", String(i));
		}
	}
	const last = run(task.last);
	if (task.live) {
		await post("live");
		await post("livesent", String(await sendImage(disk.disk)));
	}
	await post("last", await last);
	// The guest stops as on a real machine; the kernel ends, then the disk closes.
	vm.exec("poweroff", [], { user: "root" }).catch(() => {});
	const end = await vm.exited, info = disk.disk.info();
	await disk.stop();
	await post("end", JSON.stringify({ end, info }));
}

main().catch((e) => post("error", String((e as Error)?.stack ?? e)));
