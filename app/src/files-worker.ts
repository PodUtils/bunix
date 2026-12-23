// SPDX-License-Identifier: 0BSD
// Work on the files of machines that do not run. A saved file becomes a new
// machine in a place of its own, and the reader that checks the file is the
// one that writes it. Only when all is there, the page makes the machine
// known (machines.ts). So a bad file, a full drive or a closed tab never
// harms a machine that is there.

import { copiesIn, stageCopy } from "../../disk/src/folder-copy.ts";
import { openDisk, switchDisk } from "../../disk/src/home.ts";
import { importDisk } from "../../disk/src/image.ts";
import { LayerDisk } from "../../disk/src/layer.ts";
import { diskHome } from "../../disk/src/place.ts";
import { ChunkStore, CHUNK } from "../../mem/src/chunkstore.ts";
import { Codec } from "../../mem/src/codec.ts";
import { CodedError, faultOf, type Fault } from "../../mem/src/codes.ts";
import { opfsDir } from "../../mem/src/files.ts";
import { chunkIsRight } from "../../mem/src/image.ts";
import { BUCKET, placeOf } from "./content.ts";
import { readAbout, readEnvelope, sectionOf, type About, type Head } from "./envelope.ts";
import { openBase } from "./in-place.ts";
import { COPY, userDir } from "./user-files.ts";
import { describe, type Described } from "./image-hash.ts";
import { diskRef, imageOf, type MachineId } from "./machines.ts";
import { base64Bytes, type Named } from "./release.ts";

export type FilesOrder =
	/** The copies in a folder of the user (disk/src/folder-copy.ts). */
	| { t: "find"; dir: FileSystemDirectoryHandle }
	/** Make the disk of the machine `to`, which the page has made, from a copy. */
	| { t: "unfold"; dir: FileSystemDirectoryHandle; at: string; to: MachineId; image: Named }
	/** Read only the head: what the file is, and what it needs. */
	| { t: "look"; file: Blob }
	/** Read the image in the file, and compute its hash and the hashes of its chunks. */
	| { t: "hash"; file: Blob }
	/** Whether the whole image is on the disk. */
	| { t: "has"; image: Named; codec: ArrayBuffer }
	/**
	 * Make the machine `to` for a file that stays where it is: only its index
	 * is read, and its image if `only` (in-place.ts).
	 */
	| { t: "place"; file: File; to: MachineId; image: Named; only: boolean; codec: ArrayBuffer }
	/**
	 * Read all of the file, and write its image and its disk for the machine
	 * `to`, which the page has made. `image` is from a release of the site, or
	 * from "hash". `only`: the site does not have it, so all of it must be here.
	 */
	| { t: "write"; file: Blob; to: MachineId; image: Named; only: boolean; codec: ArrayBuffer };

/** A copy in a folder. `at`: the name of its directory in the folder that the user picked; "": that folder itself. */
export interface FoundCopy {
	at: string;
	/** The time of its newest state. */
	saved: number;
	bytes: number;
	about: About;
}

/** The answer to each order. */
export interface FilesAnswer {
	look: Head;
	hash: Described;
	has: boolean;
	/** Whether the whole image is on the disk now. */
	write: { complete: boolean };
	place: { complete: boolean };
	find: FoundCopy[];
	/** The state that was good. `older`: the newest one was not. */
	unfold: { about: About; saved: number; older: boolean };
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
	const { file, to, image } = o, { about, sections } = await readEnvelope(file), say = progress(file.size), ref = diskRef(to);
	if (about.image !== image.digest || o.only && !sections.image) throw new CodedError("disk-other", "the file has another image now");
	let done = 0, complete = false;
	if (sections.image) {
		complete = await writeImage(sectionOf(file, sections.image), image, o.only, o.codec, say);
		done = sections.image.bytes;
	}
	const { disk } = await openDisk(await diskHome(ref, { create: true }), { ...ref, create: true, size: 0 }, { make: async (d) => {
		await importDisk(d, sectionOf(file, sections.disk).stream(), { machine: to, onProgress: (n) => say(done + n) });
		// The changes on the disk lie on an image, and only the disk itself says which.
		if (imageOf(d.super.identity) !== image.digest) throw new CodedError("disk-other", "the disk lies on another image than the file says");
	} });
	await disk.stop();
	return { complete };
}

async function place(o: FilesOrder & { t: "place" }): Promise<{ complete: boolean }> {
	// One version of the file for all: the one that the user said yes to.
	const { to, image, file } = o, base = await openBase(file), ref = diskRef(to), { sections } = await readEnvelope(file);
	if (imageOf(base.head.identity) !== image.digest || o.only && !sections.image) throw new CodedError("disk-other", "the disk in the file lies on another image");
	const complete = o.only && await writeImage(sectionOf(file, sections.image!), image, true, o.codec, progress(sections.image!.bytes));
	const { disk } = await LayerDisk.open(await diskHome(ref, { create: true }), { ...ref, create: true, size: 0 }, base);
	await disk.stop();
	return { complete };
}

const isDir = (h: FileSystemHandle): h is FileSystemDirectoryHandle => h.kind === "directory";

/** Look in the folder, and in the directories that the page makes for copies. */
async function find(dir: FileSystemDirectoryHandle): Promise<FoundCopy[]> {
	const out: FoundCopy[] = [], look = async (d: FileSystemDirectoryHandle, at: string) => {
		const [x] = await copiesIn(userDir(d));
		if (x) out.push({ at, saved: x.saved, bytes: x.ckpt.bytes + x.segments.reduce((n, s) => n + s.pieces.at(-1)!.to, 0), about: readAbout(x.about) });
	};
	let bad: unknown = null;
	const all: [FileSystemDirectoryHandle, string][] = [[dir, ""]];
	for await (const [name, h] of (dir as FileSystemDirectoryHandle & { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries()) if (isDir(h) && COPY.test(name)) all.push([h, name]);
	// One that is not right does not hide the others.
	for (const [d, at] of all) await look(d, at).catch((e) => { bad = e; });
	if (!out.length && bad) throw bad;
	return out.sort((a, b) => b.saved - a.saved);
}

async function unfold(o: FilesOrder & { t: "unfold" }): Promise<FilesAnswer["unfold"]> {
	const { to, image, at } = o, ref = diskRef(to), dir = at ? await o.dir.getDirectoryHandle(at) : o.dir, home = await diskHome(ref, { create: true });
	const s = await stageCopy(home, ref, userDir(dir), (done, all) => (say ??= progress(all))(done));
	// Only the disk itself says which image it lies on.
	if (imageOf(s.index.disk.identity) !== image.digest) throw new CodedError("disk-other", "the disk lies on another image than the copy says");
	await switchDisk(home, ref, s.dir);
	return { about: readAbout(s.index.about), saved: s.index.saved, older: s.older || s.lost };
}
let say: ((done: number) => void) | null = null;

async function hash(file: Blob): Promise<Described> {
	const { about, sections } = await readEnvelope(file);
	if (!sections.image) throw new CodedError("content-missing", "the file has no image");
	const got = await describe(sectionOf(file, sections.image), progress(sections.image.bytes));
	if (got.digest !== about.image) throw new CodedError("content-damaged", "the image in the file does not have its hash");
	return got;
}

async function has(p: Named, codec: ArrayBuffer): Promise<boolean> {
	const store = await openStore(p, new Codec(codec));
	try {
		return store.id?.sha256 === p.digest && store.complete;
	} finally {
		store.close();
	}
}

const run = (o: FilesOrder): Promise<FilesAnswer[keyof FilesAnswer]> =>
	o.t === "look" ? readEnvelope(o.file) : o.t === "hash" ? hash(o.file) : o.t === "has" ? has(o.image, o.codec) : o.t === "place" ? place(o) : o.t === "find" ? find(o.dir) : o.t === "unfold" ? unfold(o) : write(o);

scope.onmessage = ({ data }) => {
	run(data).then((answer) => scope.postMessage({ t: "done", answer }), (e) => scope.postMessage({ t: "error", error: faultOf(e) }));
};
