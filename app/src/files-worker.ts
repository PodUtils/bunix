// SPDX-License-Identifier: 0BSD
// Work on the files of machines that do not run. A saved file becomes a new
// machine in a place of its own: first all of it is read and checked, and
// nothing is written; then its parts and its disk are written; and only when
// all is there, the page makes it known (machines.ts). So a bad file, a full
// drive or a closed tab never harms a machine that is there.

import { SegDisk } from "../../disk/src/disk.ts";
import { importDisk } from "../../disk/src/image.ts";
import { opfsFiles } from "../../disk/src/opfs.ts";
import { diskPath as placeOf } from "../../disk/src/place.ts";
import { ChunkStore, CHUNK } from "../../mem/src/chunkstore.ts";
import { Codec } from "../../mem/src/codec.ts";
import { CodedError, faultOf, type Fault } from "../../mem/src/codes.ts";
import { opfsDir } from "../../mem/src/files.ts";
import { chunkIsRight } from "../../mem/src/image.ts";
import { BUCKET, imageDir, partDigest } from "./content.ts";
import { openEnvelope, WHOLE, type Head } from "./envelope.ts";
import type { Taker } from "./golden.ts";
import { diskPath, ownerOf, ownerText, type MachineId } from "./machines.ts";
import { checkPack } from "./pack-check.ts";
import { base64Bytes, part, type Digest } from "./release.ts";

export type FilesOrder =
	/** Read the file to its end. */
	| { t: "look"; file: Blob }
	/** Write its image and its disk for the machine `to`, which the page has made. */
	| { t: "write"; file: Blob; to: MachineId; codec: ArrayBuffer };

/** The small parts that a file has, for the content store of the page. */
export type Small = { digest: Digest; files: [string, ArrayBuffer][] }[];
export type FilesReport =
	| { t: "progress"; done: number; all: number }
	| { t: "looked"; head: Head; small: Small }
	| { t: "done" }
	| { t: "error"; error: Fault };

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

/** Give the image in the file, chunk by chunk, each one checked with the hash of its release. */
async function image(t: Taker, head: Head, digest: Digest, bytes: number, each: (c: number, b: Uint8Array) => void): Promise<void> {
	const p = part(head.release, digest), hashes = p.chunks ? base64Bytes(p.chunks) : null;
	if (bytes !== p.bytes || !hashes) throw new CodedError("content-damaged", "the image in the file is not the one of its release");
	for (let c = 0; c * CHUNK < bytes; c++) {
		const b = await t.bytes(Math.min(CHUNK, bytes - c * CHUNK)).catch(() => { throw new CodedError("content-damaged", "the file ends too early"); });
		if (!(await chunkIsRight(hashes, c, b))) throw new CodedError("content-damaged", `chunk ${c} of the image in the file`);
		each(c, b);
	}
}

async function look(file: Blob): Promise<FilesReport> {
	const { head, rest, at } = await openEnvelope(file.stream()), say = progress(file.size), small: Small = [];
	let done = at;
	for (const s of head.sections) {
		if ("disk" in s) {
			const start = done, d = await checkPack(rest, (n) => say(start + n)), owner = ownerOf(d.identity);
			// The changes of the disk lie on an image. It must be the one that the release in the file names.
			if (!owner || owner.image !== head.release.systems[head.system]!.image) throw new CodedError("disk-other", "the disk does not belong to the release in the file");
			break;
		}
		if (s.files[0]![0] === WHOLE) {
			await image(rest, head, s.part, s.files[0]![1], (c) => say(done + c * CHUNK));
			done += s.files[0]![1];
			continue;
		}
		const files: [string, ArrayBuffer][] = [];
		for (const [name, n] of s.files) files.push([name, (await rest.bytes(n).catch(() => { throw new CodedError("content-damaged", "the file ends too early"); })).buffer]);
		if (await partDigest(files) !== s.part) throw new CodedError("content-damaged", `the part ${s.part} in the file`);
		done += s.files.reduce((n, [, b]) => n + b, 0);
		small.push({ digest: s.part, files });
	}
	rest.cancel();
	return { t: "looked", head, small };
}

async function write(file: Blob, to: MachineId, codec: ArrayBuffer): Promise<FilesReport> {
	const { head, rest, at } = await openEnvelope(file.stream()), say = progress(file.size);
	let done = at;
	for (const s of head.sections) {
		if ("disk" in s) {
			const d = await SegDisk.open(opfsFiles((await placeOf(diskPath(to))).dir), { name: to });
			try {
				const start = done, system = head.release.systems[head.system]!;
				// A new name for the disk, so no other copy can use its saved memory, and the new owner.
				await importDisk(d, rest.section(), { identity: ownerText({ machine: to, image: system.image }), onProgress: (n) => say(start + n) });
				await d.stop();
			} catch (e) {
				d.close();
				throw e;
			}
			break;
		}
		if (s.files[0]![0] === WHOLE) {
			const c = new Codec(codec), store = await ChunkStore.open(await opfsDir(imageDir(s.part), BUCKET), c, 1000), size = s.files[0]![1];
			try {
				if (store.id?.sha256 !== s.part) store.reset({ sha256: s.part, size });
				await image(rest, head, s.part, size, (i, b) => {
					say(done + i * CHUNK);
					if (store.has(i)) return;
					c.raw.set(b);
					if (!store.store(i)) throw new CodedError("disk-full", "no room for the image");
				});
				store.flush();
			} finally {
				store.close();
			}
			done += size;
			continue;
		}
		for (const [, n] of s.files) {
			await rest.bytes(n);
			done += n;
		}
	}
	rest.cancel();
	return { t: "done" };
}

scope.onmessage = ({ data: m }) => {
	(m.t === "look" ? look(m.file) : write(m.file, m.to, m.codec)).then((r) => scope.postMessage(r), (e) => scope.postMessage({ t: "error", error: faultOf(e) }));
};
