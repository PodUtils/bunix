// SPDX-License-Identifier: 0BSD
// Work on the files of a machine that does not run: put a saved machine in
// its place, or erase it. The image of the system stays, so that a new start
// needs no download.

import { SegDisk } from "../../disk/src/disk.ts";
import { importDisk } from "../../disk/src/image.ts";
import { opfsFiles } from "../../disk/src/opfs.ts";
import { diskPath, findDisk } from "../../disk/src/place.ts";
import { Codec } from "../../mem/src/codec.ts";
import { opfsDir, openWait } from "../../mem/src/files.ts";
import { SnapFile } from "../../mem/src/snapfile.ts";
import { checkPack } from "./pack-check.ts";
import { DIR, DISK_PATH, imageOfDisk } from "./site.ts";

export type FilesOrder =
	| { t: "look"; file: Blob }
	| { t: "import"; file: Blob; codec: ArrayBuffer }
	| { t: "erase"; codec: ArrayBuffer };

export type FilesReport =
	| { t: "progress"; done: number; all: number }
	/** The image that the machine in the file belongs to. */
	| { t: "looked"; sha256: string }
	| { t: "done" }
	| { t: "error"; name: string; message: string };

const scope = globalThis as unknown as { postMessage(m: FilesReport): void; onmessage: (e: MessageEvent<FilesOrder>) => void };

function progress(all: number): (done: number) => void {
	let last = 0;
	return (done) => {
		const now = performance.now();
		if (done < all && now - last < 150) return;
		last = now;
		scope.postMessage({ t: "progress", done, all });
	};
}

/** Forget the memory of the stopped machine. This comes first: it must never meet another disk. */
async function dropSnapshot(codec: ArrayBuffer): Promise<void> {
	const f = new SnapFile(await openWait(await opfsDir(`${DIR}/machine`), "snapshot"), new Codec(codec));
	f.clear();
	f.trim();
	f.close();
}

async function open(): Promise<SegDisk> {
	// The worker of a machine that just ended gives its files back some time later.
	return SegDisk.open(opfsFiles((await diskPath(DISK_PATH)).dir), { name: DISK_PATH, waitMs: 15_000, damaged: true });
}

async function run(m: FilesOrder): Promise<FilesReport> {
	if (m.t === "look") {
		const head = await checkPack(m.file.stream(), progress(m.file.size)), sha256 = imageOfDisk(head.identity);
		if (!sha256) throw Object.assign(new Error("the file is a disk, but not of this Linux"), { name: "OtherDisk" });
		return { t: "looked", sha256 };
	}
	await dropSnapshot(m.codec);
	if (m.t === "import") {
		const d = await open();
		try {
			await importDisk(d, m.file.stream(), { onProgress: progress(m.file.size) });
			await d.stop();
		} catch (e) {
			d.close();
			throw e;
		}
	} else if (await findDisk(DISK_PATH)) {
		(await open()).close();
		const { dir } = await diskPath(DISK_PATH);
		// The superblock goes first: from then on there is no disk.
		await dir.removeEntry("super").catch(() => {});
		for await (const name of (dir as unknown as { keys(): AsyncIterable<string> }).keys()) await dir.removeEntry(name, { recursive: true }).catch(() => {});
	}
	return { t: "done" };
}

scope.onmessage = ({ data }) => {
	run(data).then((r) => scope.postMessage(r), (e) => scope.postMessage({ t: "error", name: (e as Error)?.name ?? "Error", message: (e as Error)?.message ?? String(e) }));
};
