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
import { BUCKET, placeOf } from "./content.ts";
import { readEnvelope, sectionOf, type Head, type Section } from "./envelope.ts";
import { describe, type Described } from "./image-hash.ts";
import { baseOf, diskRef, sameBase, type MachineId } from "./machines.ts";
import { base64Bytes, sameList, type Named } from "./release.ts";

export type FilesOrder =
	/** Read only the head: what the file is, and what it needs. */
	| { t: "look"; file: Blob }
	/** Read the image and the layers in the file, and compute their hashes and the hashes of their chunks. */
	| { t: "hash"; file: Blob }
	/** Whether the whole image and the layers after it in the list are on the disk. */
	| { t: "has"; base: Named[]; codec: ArrayBuffer }
	/**
	 * Read all of the file, and write its base and its disk for the machine
	 * `to`, which the page has made. `base` is the image and its layers, from a
	 * release of the site, or from "hash". `only`: the site does not have it,
	 * so all of it must be here.
	 */
	| { t: "write"; file: Blob; to: MachineId; base: Named[]; only: boolean; codec: ArrayBuffer };

/** The answer to each order. */
export interface FilesAnswer {
	look: Head;
	hash: Described[];
	has: boolean;
	/** Whether the whole base is on the disk now. */
	write: { complete: boolean };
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

const openStore = async (p: Named, c: Codec) => ChunkStore.open(await opfsDir(placeOf(p), BUCKET), c, { id: { sha256: p.digest, size: p.bytes }, waitMs: 1000 });

/** Write the image to its store, chunk by chunk, each one compared with the hash that the page knows. The result: all of it is there. */
async function writeImage(from: Blob, p: Named, only: boolean, codec: ArrayBuffer, say: (done: number) => void): Promise<boolean> {
	if (from.size !== p.bytes || !p.chunks) throw new CodedError("content-damaged", `the image in the file has ${from.size} bytes`);
	const hashes = base64Bytes(p.chunks), c = new Codec(codec), store = await openStore(p, c);
	try {
		for (let i = 0; i * CHUNK < p.bytes; i++) {
			const b = new Uint8Array(await from.slice(i * CHUNK, (i + 1) * CHUNK).arrayBuffer());
			if (!(await chunkIsRight(hashes, i, b))) throw new CodedError("content-damaged", `chunk ${i} of the image in the file`);
			say(i * CHUNK);
			// A chunk of a store that nobody can fill again is read, not only looked up.
			if (only ? store.load(i) : store.has(i)) continue;
			// A machine that runs on the same image writes the store. The site can still have the chunk.
			if (!store.writes && !only) continue;
			c.raw.set(b);
			if (!store.store(i)) throw new CodedError(store.writes ? "disk-full" : "disk-in-use", "the image cannot be kept");
		}
		store.flush();
		return store.complete;
	} finally {
		store.close();
	}
}

async function write(o: FilesOrder & { t: "write" }): Promise<{ complete: boolean }> {
	const { file, to } = o, { about, sections } = await readEnvelope(file), say = progress(file.size), ref = diskRef(to), base = { image: about.image, layers: about.layers ?? [] }, inFile = imagesIn(sections);
	if (!sameList([base.image, ...base.layers], o.base.map((p) => p.digest)) || o.only && !inFile.length) throw new CodedError("disk-other", "the file has another image now");
	let done = 0, complete = inFile.length > 0;
	for (const [i, s] of inFile.entries()) {
		const all = await writeImage(sectionOf(file, s), o.base[i]!, o.only, o.codec, (n) => say(done + n));
		complete &&= all;
		done += s.bytes;
	}
	const { disk } = await openDisk(await diskHome(ref, { create: true }), { ...ref, create: true, size: 0 }, { make: async (d) => {
		await importDisk(d, sectionOf(file, sections.disk).stream(), { machine: to, onProgress: (n) => say(done + n) });
		// The changes on the disk lie on an image, and only the disk itself says which.
		const own = baseOf(d.super.identity);
		if (!own || !sameBase(own, base)) throw new CodedError("disk-other", "the disk lies on another image than the file says");
	} });
	await disk.stop();
	return { complete };
}

/** The image and the layers in a file, in their order. */
const imagesIn = ({ image, layers = [] }: Head["sections"]): Section[] => (image ? [image, ...layers] : []);

async function hash(file: Blob): Promise<Described[]> {
	const { about, sections } = await readEnvelope(file), all = imagesIn(sections), say = progress(all.reduce((n, s) => n + s.bytes, 0)), out: Described[] = [];
	if (!all.length) throw new CodedError("content-missing", "the file has no image");
	let done = 0;
	for (const s of all) {
		out.push(await describe(sectionOf(file, s), (n) => say(done + n)));
		done += s.bytes;
	}
	if (!sameList(out.map((x) => x.digest), [about.image, ...about.layers ?? []])) throw new CodedError("content-damaged", "the image in the file does not have its hash");
	return out;
}

async function has(p: Named, codec: ArrayBuffer): Promise<boolean> {
	const store = await openStore(p, new Codec(codec));
	try {
		return store.id?.sha256 === p.digest && store.complete;
	} finally {
		store.close();
	}
}

async function hasAll(base: Named[], codec: ArrayBuffer): Promise<boolean> {
	for (const p of base) if (!(await has(p, codec))) return false;
	return true;
}

const run = (o: FilesOrder): Promise<FilesAnswer[keyof FilesAnswer]> =>
	o.t === "look" ? readEnvelope(o.file) : o.t === "hash" ? hash(o.file) : o.t === "has" ? hasAll(o.base, o.codec) : write(o);

scope.onmessage = ({ data }) => {
	run(data).then((answer) => scope.postMessage({ t: "done", answer }), (e) => scope.postMessage({ t: "error", error: faultOf(e) }));
};
