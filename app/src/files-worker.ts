// SPDX-License-Identifier: 0BSD
// Work on the files of machines that do not run. A saved file becomes a new
// machine in a place of its own, and the reader that checks the file is the
// one that writes it. Only when all is there, the page makes the machine
// known (machines.ts). So a bad file, a full drive or a closed tab never
// harms a machine that is there.

import { openDisk } from "../../disk/src/home.ts";
import { importDisk } from "../../disk/src/image.ts";
import { diskHome } from "../../disk/src/place.ts";
import { ChunkStore, CHUNK } from "../../mem/src/chunkstore.ts";
import { Codec } from "../../mem/src/codec.ts";
import { CodedError, faultOf, type Fault } from "../../mem/src/codes.ts";
import { opfsDir } from "../../mem/src/files.ts";
import { chunkIsRight } from "../../mem/src/image.ts";
import { BUCKET, imageDir } from "./content.ts";
import { openEnvelope, type Head } from "./envelope.ts";
import type { Taker } from "./golden.ts";
import { diskRef, imageOf, type MachineId } from "./machines.ts";
import { base64Bytes, part, treeOf, type Named } from "./release.ts";

export type FilesOrder =
	/** Read only the head: what the file is, and what it needs. */
	| { t: "look"; file: Blob }
	/** Whether the whole image is on the disk. */
	| { t: "has"; image: Named; codec: ArrayBuffer }
	/** Read all of it, and write its image and its disk for the machine `to`, which the page has made. */
	| { t: "write"; file: Blob; to: MachineId; codec: ArrayBuffer };

export type FilesReport =
	| { t: "progress"; done: number; all: number }
	| { t: "looked"; head: Head }
	| { t: "has"; yes: boolean }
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

const exact = (t: Taker, n: number) => t.bytes(n).catch(() => { throw new CodedError("content-damaged", "the file ends too early"); });

const openStore = async (p: Named, c: Codec) => ChunkStore.open(await opfsDir(imageDir(await treeOf(p.chunks!)), BUCKET), c, { waitMs: 1000 });

/** Write the image to its store, chunk by chunk, each one compared with the hash in its release. */
async function image(t: Taker, p: Named, codec: ArrayBuffer, say: (done: number) => void): Promise<void> {
	// The place has the name of this list, so a file with a false list gets a place of its own.
	const hashes = base64Bytes(p.chunks!), { digest } = p, c = new Codec(codec), store = await openStore(p, c);
	try {
		if (store.id?.sha256 !== digest) store.reset({ sha256: digest, size: p.bytes });
		for (let i = 0; i * CHUNK < p.bytes; i++) {
			const b = await exact(t, Math.min(CHUNK, p.bytes - i * CHUNK));
			if (!(await chunkIsRight(hashes, i, b))) throw new CodedError("content-damaged", `chunk ${i} of the image in the file`);
			say(i * CHUNK);
			if (store.has(i)) continue;
			// A machine that runs on the same image writes the store.
			if (!store.writes) continue;
			c.raw.set(b);
			if (!store.store(i)) throw new CodedError("disk-full", "no room for the image");
		}
		store.flush();
	} finally {
		store.close();
	}
}

async function write(file: Blob, to: MachineId, codec: ArrayBuffer): Promise<FilesReport> {
	const { head, rest, at } = await openEnvelope(file.stream()), p = part(head.release, head.release.systems[head.system]!.image), say = progress(file.size);
	let done = at;
	if ("image" in head.sections[0]!) {
		await image(rest, p, codec, (n) => say(at + n));
		done += p.bytes;
	}
	const ref = diskRef(to), start = done;
	const { disk } = await openDisk(await diskHome(ref, { create: true }), { ...ref, create: true, size: 0 }, { make: async (d) => {
		await importDisk(d, rest.section(), { machine: to, onProgress: (n) => say(start + n) });
		// The changes of the disk lie on an image. It must be the one that the release in the file names.
		if (imageOf(d.super.identity) !== p.digest) throw new CodedError("disk-other", "the disk does not belong to the release in the file");
	} });
	await disk.stop();
	rest.cancel();
	return { t: "done" };
}

async function look(file: Blob): Promise<FilesReport> {
	const { head, rest } = await openEnvelope(file.stream());
	rest.cancel();
	return { t: "looked", head };
}

async function has(p: Named, codec: ArrayBuffer): Promise<FilesReport> {
	const store = await openStore(p, new Codec(codec));
	try {
		return { t: "has", yes: store.id?.sha256 === p.digest && store.complete };
	} finally {
		store.close();
	}
}

scope.onmessage = ({ data: m }) => {
	(m.t === "look" ? look(m.file) : m.t === "has" ? has(m.image, m.codec) : write(m.file, m.to, m.codec)).then((r) => scope.postMessage(r), (e) => scope.postMessage({ t: "error", error: faultOf(e) }));
};
