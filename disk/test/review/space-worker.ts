// SPDX-License-Identifier: 0BSD
import { SegDisk } from "../../src/disk.ts";
import { Limit } from "../../src/limit.ts";
import { opfsFiles } from "../../src/opfs.ts";
import { BLOCK, changesIn, dataOf } from "../history.ts";

async function check(faults: number) {
	const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("disk-" + faults, { create: true });
	const limit = new Limit(), events: string[] = [];
	let errors = 0, reads = 0, bodies = 0;
	const disk = await SegDisk.open(limit.files(opfsFiles(dir)), {
		create: true, batch: 4,
		onEvent(e) {
			if (e.type === "space") events.push(e.state);
			else {
				events.push(e.error.name);
				if (++errors === 2) {
					limit.bytes = Infinity;
					disk.retry();
					events.push("removed limit and requested retry");
				}
			}
		},
		delay: async () => { limit.bytes = Infinity; },
	});
	try {
		await disk.format({ size: 2048 * BLOCK, segment: 256 * 1024 });
		for (let b = 0; b < 512; b += 16) await disk.write(b * BLOCK, [dataOf(1, b, 16)]);
		await disk.flush();
		await disk.discard(0, 384 * BLOCK);
		await disk.flush();
		if (!disk.keeper.collector.dead().length) throw new Error("no empty segment");
		const id = disk.keeper.ckpt.id;
		for (const file of disk.keeper.files.ckpts) {
			const read = file.read.bind(file), write = file.write.bind(file);
			const active = () => disk.space !== "ok" && disk.keeper.ckpt.id === id;
			file.read = (buf, p) => {
				const n = read(buf, p);
				if (p.at === BLOCK && n && active() && ++reads <= faults) buf[0]! ^= 1;
				return n;
			};
			file.write = (buf, p) => {
				if (p.at === BLOCK && active()) bodies++;
				return write(buf, p);
			};
		}
		limit.bytes = limit.used + 256 * 1024;
		for (let b = 512; b < 1280; b += 16) await disk.write(b * BLOCK, [dataOf(1, b, 16)]);
		await disk.flush();
		disk.close();
		const next = await SegDisk.open(opfsFiles(dir));
		try {
			for (const [block, expected] of [[0, 0], [511, 1], [1279, 1]] as const) {
				const got = new Uint8Array(BLOCK);
				await next.read(block * BLOCK, [got]);
				if (!changesIn(got, block).every(x => x === expected)) throw new Error("wrong block " + block);
			}
		} finally {
			next.close();
		}
		return { errors, reads, bodies, events };
	} finally {
		disk.close();
	}
}
try {
	const healthy = await check(0), fault = await check(8);
	const good = healthy.bodies > 0 && healthy.errors === 0 && fault.reads > 0 && fault.errors <= 2;
	await fetch("/api/" + (good ? "pass" : "fail"), { method: "POST", body: JSON.stringify({ healthy, fault }) });
} catch (e) {
	await fetch("/api/fail", { method: "POST", body: String(e) });
}
