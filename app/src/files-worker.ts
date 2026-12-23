// SPDX-License-Identifier: 0BSD
// Work on the files of machines that do not run. A saved file becomes a new
// machine in a place of its own, and the reader that checks the file is the
// one that writes it. Only when all is there, the page makes the machine
// known (machines.ts). So a bad file, a full drive or a closed tab never
// harms a machine that is there.

import { SegDisk } from "../../disk/src/disk.ts";
import { importDisk } from "../../disk/src/image.ts";
import { opfsFiles } from "../../disk/src/opfs.ts";
import { diskDir } from "../../disk/src/place.ts";
import { ChunkStore, CHUNK } from "../../mem/src/chunkstore.ts";
import { Codec } from "../../mem/src/codec.ts";
import { CodedError, faultOf, type Fault } from "../../mem/src/codes.ts";
import { opfsDir } from "../../mem/src/files.ts";
import { chunkIsRight } from "../../mem/src/image.ts";
import { BUCKET, imageDir, partDigest } from "./content.ts";
import { openEnvelope, WHOLE, type Head } from "./envelope.ts";
import type { Taker } from "./golden.ts";
import { diskRef, imageOf, imageText, type MachineId } from "./machines.ts";
import { base64Bytes, part, type Digest } from "./release.ts";

export type FilesOrder =
	/** Read only the head: what the file is, and what it needs. */
	| { t: "look"; file: Blob }
	/** Read all of it, and write its image and its disk for the machine `to`, which the page has made. */
	| { t: "write"; file: Blob; to: MachineId; codec: ArrayBuffer | null };

/** The small parts that a file has, for the content store of the page. Their hashes are correct. */
export type Small = { digest: Digest; files: [string, ArrayBuffer][] }[];
export type FilesReport =
	| { t: "progress"; done: number; all: number }
	| { t: "looked"; head: Head }
	| { t: "done"; small: Small }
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

const exact = (t: Taker, n: number) => t.bytes(n).catch(() => { throw new CodedError("content-damaged", "the file ends too early"); });

/** Write the image to its store, chunk by chunk, each one compared with the hash in its release. */
async function image(t: Taker, head: Head, digest: Digest, codec: ArrayBuffer, say: (done: number) => void): Promise<void> {
	const p = part(head.release, digest), hashes = p.chunks ? base64Bytes(p.chunks) : null;
	if (!hashes) throw new CodedError("content-damaged", "the release in the file has no hashes for its image");
	const c = new Codec(codec), store = await ChunkStore.open(await opfsDir(imageDir(digest), BUCKET), c, 1000);
	try {
		if (store.id?.sha256 !== digest) store.reset({ sha256: digest, size: p.bytes });
		for (let i = 0; i * CHUNK < p.bytes; i++) {
			const b = await exact(t, Math.min(CHUNK, p.bytes - i * CHUNK));
			if (!(await chunkIsRight(hashes, i, b))) throw new CodedError("content-damaged", `chunk ${i} of the image in the file`);
			say(i * CHUNK);
			if (store.has(i)) continue;
			c.raw.set(b);
			if (!store.store(i)) throw new CodedError("disk-full", "no room for the image");
		}
		store.flush();
	} finally {
		store.close();
	}
}

async function write(file: Blob, to: MachineId, given: ArrayBuffer | null): Promise<FilesReport> {
	const { head, rest, at } = await openEnvelope(file.stream()), system = head.release.systems[head.system]!, say = progress(file.size), small: Small = [];
	let done = at;
	for (const s of head.sections) {
		if ("disk" in s) {
			const { dir } = await diskDir(diskRef(to), { create: true }), start = done;
			const d = await SegDisk.open(opfsFiles(dir), { name: to, machine: to, create: true });
			try {
				await importDisk(d, rest.section(), { machine: to, onProgress: (n) => say(start + n) });
				// The changes of the disk lie on an image. It must be the one that the release in the file names.
				if (imageOf(d.super.identity) !== system.image) throw new CodedError("disk-other", "the disk does not belong to the release in the file");
				await d.stop();
			} catch (e) {
				d.close();
				throw e;
			}
			continue;
		}
		const bytes = s.files.reduce((n, [, b]) => n + b, 0);
		if (s.files[0]![0] === WHOLE) {
			const codec = small.find((x) => x.digest === system.runtime)?.files.find(([f]) => f === "codec.wasm")?.[1] ?? given;
			if (!codec) throw new CodedError("content-missing", "codec.wasm");
			const start = done;
			await image(rest, head, s.part, codec, (n) => say(start + n));
		} else {
			const files: [string, ArrayBuffer][] = [];
			for (const [name, n] of s.files) files.push([name, (await exact(rest, n)).buffer]);
			if (await partDigest(files) !== s.part) throw new CodedError("content-damaged", `the part ${s.part} in the file`);
			small.push({ digest: s.part, files });
		}
		done += bytes;
	}
	rest.cancel();
	return { t: "done", small };
}

async function look(file: Blob): Promise<FilesReport> {
	const { head, rest } = await openEnvelope(file.stream());
	rest.cancel();
	return { t: "looked", head };
}

scope.onmessage = ({ data: m }) => {
	(m.t === "look" ? look(m.file) : write(m.file, m.to, m.codec)).then((r) => scope.postMessage(r), (e) => scope.postMessage({ t: "error", error: faultOf(e) }));
};
