// SPDX-License-Identifier: 0BSD
// Make the folder format with the disk writer and the contents of a real guest export.

import { randomUUID } from "node:crypto";
import { createWriteStream, openAsBlob } from "node:fs";
import { mkdir, open, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { SegDisk } from "../../../disk/src/disk.ts";
import { updateCopy, type UserDir } from "../../../disk/src/folder-copy.ts";
import { importDisk } from "../../../disk/src/image.ts";
import { nodeFiles } from "../../../disk/src/node-files.ts";
import { readEnvelope, sectionOf } from "../../src/envelope.ts";

export async function checkpoint(path: string, folder: string, scratch: string): Promise<void> {
	const file = await openAsBlob(path), { about, sections } = await readEnvelope(file);
	const dir = join(folder, `bunix-${about.machine.id.slice(0, 8)}`);
	await mkdir(dir);
	await mkdir(scratch);
	const out: UserDir = {
		list: () => readdir(dir),
		size: name => stat(join(dir, name)).then(s => s.size, e => { if (e.code === "ENOENT") return null; throw e; }),
		async read(name, at, bytes) {
			const f = await open(join(dir, name), "r");
			try {
				const b = Buffer.alloc(bytes), n = await f.read(b, 0, bytes, at);
				return b.subarray(0, n.bytesRead);
			} finally { await f.close(); }
		},
		write: (name, data) => pipeline(data, createWriteStream(join(dir, name))),
		remove: name => rm(join(dir, name)),
	};
	const disk = await SegDisk.open(nodeFiles(scratch), { create: true });
	try {
		await importDisk(disk, sectionOf(file, sections.disk).stream(), { machine: about.machine.id });
		await updateCopy(out, disk, { about });
	} finally {
		await disk.stop();
	}
	for (const [i, section] of [sections.image!, ...sections.layers ?? []].entries()) {
		const digest = [about.image, ...about.layers ?? []][i];
		await pipeline(sectionOf(file, section).stream(), createWriteStream(join(dir, `system-1-${digest}-${randomUUID()}.erofs`)));
	}
}
