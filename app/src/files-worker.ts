// SPDX-License-Identifier: 0BSD
// Work on the files of machines that do not run. A saved file becomes a new
// machine in a place of its own, and the reader that checks the file is the
// one that writes it. Only when all is there, the page makes the machine
// known (machines.ts). So a bad file, a full drive or a closed tab never
// harms a machine that is there.

import { openDisk } from "../../disk/src/home.ts";
import { importDisk } from "../../disk/src/image.ts";
import { diskHome } from "../../disk/src/place.ts";
import { ChunkStore } from "../../mem/src/chunkstore.ts";
import { Codec } from "../../mem/src/codec.ts";
import { CodedError, faultOf, type Fault } from "../../mem/src/codes.ts";
import { opfsDir } from "../../mem/src/files.ts";
import { listName } from "../../mem/src/image.ts";
import { BUCKET, placeOf } from "./content.ts";
import { readEnvelope, sectionOf, type Head } from "./envelope.ts";
import { describe, type Described } from "./image-hash.ts";
import { holdsAll, keepImage } from "./image-store.ts";
import { diskRef, imageOf, type MachineId } from "./machines.ts";
import { base64Bytes, type Named } from "./release.ts";

export type FilesOrder =
	/** Read only the head: what the file is, and what it needs. */
	| { t: "look"; file: Blob }
	/** Read the image in the file, and compute its hash and the hashes of its chunks. */
	| { t: "hash"; file: Blob }
	/** Whether the whole image is on the disk, and each chunk of it can be read. */
	| { t: "has"; image: Named; codec: ArrayBuffer }
	/**
	 * Read all of the file, and write its image and its disk for the machine
	 * `to`, which the page has made. `image` is from a release of the site, or
	 * from "hash". `only`: the site does not have it, so all of it must be here.
	 */
	| { t: "write"; file: Blob; to: MachineId; image: Named; only: boolean; codec: ArrayBuffer };

/** The answer to each order. */
export interface FilesAnswer {
	look: Head;
	hash: Described;
	has: boolean;
	/** Whether the whole image is on the disk now. */
	write: { complete: boolean; imageFault?: Fault };
}
export type FilesReport =
	| { t: "progress"; done: number; all: number }
	| { t: "done"; answer: FilesAnswer[keyof FilesAnswer] }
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

async function openStore(p: Named, codec: ArrayBuffer): Promise<ChunkStore> {
	const c = new Codec(codec);
	return ChunkStore.open(await opfsDir(placeOf(p), BUCKET), c, { waitMs: 1000, by: p.chunks ? listName(c, base64Bytes(p.chunks)) : "" });
}

async function write(o: FilesOrder & { t: "write" }): Promise<FilesAnswer["write"]> {
	const { file, to, image } = o, { about, sections } = await readEnvelope(file), say = progress(file.size), ref = diskRef(to);
	if (about.image !== image.digest || o.only && !sections.image) throw new CodedError("disk-other", "the file has another image now");
	let done = 0, complete = false, imageFault: Fault | undefined;
	if (sections.image) {
		const store = await openStore(image, o.codec);
		try {
			complete = await keepImage(sectionOf(file, sections.image), image, store, o.only, say, (f) => { imageFault = f; });
		} finally {
			store.close();
		}
		done = sections.image.bytes;
	}
	const { disk } = await openDisk(await diskHome(ref, { create: true }), { ...ref, create: true, size: 0 }, { make: async (d) => {
		await importDisk(d, sectionOf(file, sections.disk).stream(), { machine: to, onProgress: (n) => say(done + n) });
		// The changes on the disk lie on an image, and only the disk itself says which.
		if (imageOf(d.super.identity) !== image.digest) throw new CodedError("disk-other", "the disk lies on another image than the file says");
	} });
	await disk.stop();
	return { complete, imageFault };
}

async function hash(file: Blob): Promise<Described> {
	const { about, sections } = await readEnvelope(file);
	if (!sections.image) throw new CodedError("content-missing", "the file has no image");
	const got = await describe(sectionOf(file, sections.image), progress(sections.image.bytes));
	if (got.digest !== about.image) throw new CodedError("content-damaged", "the image in the file does not have its hash");
	return got;
}

async function has(p: Named, codec: ArrayBuffer): Promise<boolean> {
	const store = await openStore(p, codec);
	try {
		return holdsAll(store, p);
	} finally {
		store.close();
	}
}

const run = (o: FilesOrder): Promise<FilesAnswer[keyof FilesAnswer]> =>
	o.t === "look" ? readEnvelope(o.file) : o.t === "hash" ? hash(o.file) : o.t === "has" ? has(o.image, o.codec) : write(o);

scope.onmessage = ({ data }) => {
	run(data).then((answer) => scope.postMessage({ t: "done", answer }), (e) => scope.postMessage({ t: "error", error: faultOf(e) }));
};
