// SPDX-License-Identifier: 0BSD
// Work on the files of machines that do not run. A saved file becomes a new
// machine in a place of its own, and the reader that checks the file is the
// one that writes it. Only when all is there, the page makes the machine
// known (machines.ts). So a bad file, a full drive or a closed tab never
// harms a machine that is there.

import { copiesIn } from "../../disk/src/folder-copy.ts";
import { openDisk, switchDisk } from "../../disk/src/home.ts";
import { importDisk } from "../../disk/src/image.ts";
import { LayerDisk } from "../../disk/src/layer.ts";
import { diskHome } from "../../disk/src/place.ts";
import { ChunkStore } from "../../mem/src/chunkstore.ts";
import { Codec } from "../../mem/src/codec.ts";
import { CodedError, faultOf, type Fault } from "../../mem/src/codes.ts";
import { opfsDir } from "../../mem/src/files.ts";
import { listName } from "../../mem/src/image.ts";
import { BUCKET, placeOf } from "./content.ts";
import { readAbout, readEnvelope, sectionOf, type About, type Head } from "./envelope.ts";
import { openBase } from "./in-place.ts";
import { restoreCopyImage } from "./share/restore-copy.ts";
import { COPY, userDir } from "./user-files.ts";
import { describe, type Described } from "./image-hash.ts";
import { holdsAll, keepImage } from "./image-store.ts";
import { diskRef, imageOf, type MachineId } from "./machines.ts";
import { base64Bytes, type Named } from "./release.ts";

export type FilesOrder =
	/** The copies in a folder of the user (disk/src/folder-copy.ts). */
	| { t: "find"; dir: FileSystemDirectoryHandle }
	/** Make the disk of the machine `to`, which the page has made, from a copy. */
	| { t: "unfold"; dir: FileSystemDirectoryHandle; at: string; to: MachineId; codec: ArrayBuffer; allowed: Pick<About, "image" | "system">[] }
	/** Read only the head: what the file is, and what it needs. */
	| { t: "look"; file: Blob }
	/** Read the image in the file, and compute its hash and the hashes of its chunks. */
	| { t: "hash"; file: Blob }
	/** Whether the whole image is on the disk, and each chunk of it can be read. */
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
	choices: About[];
}

/** The answer to each order. */
export interface FilesAnswer {
	look: Head;
	hash: Described;
	has: boolean;
	/** Whether the whole image is on the disk now. */
	write: { complete: boolean; imageFault?: Fault };
	place: { complete: boolean };
	find: FoundCopy[];
	/** The state that was good. `older`: the newest one was not. */
	unfold: { about: About; saved: number; older: boolean; image: Described };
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

async function takeImage(from: Blob, image: Named, only: boolean, codec: ArrayBuffer, say: (done: number) => void, bad?: (f: Fault) => void): Promise<boolean> {
	const store = await openStore(image, codec);
	try {
		return await keepImage(from, image, store, only, say, bad);
	} finally {
		store.close();
	}
}

async function write(o: FilesOrder & { t: "write" }): Promise<FilesAnswer["write"]> {
	const { file, to, image } = o, { about, sections } = await readEnvelope(file), say = progress(file.size), ref = diskRef(to);
	if (about.image !== image.digest || o.only && !sections.image) throw new CodedError("disk-other", "the file has another image now");
	let done = 0, complete = false, imageFault: Fault | undefined;
	if (sections.image) {
		complete = await takeImage(sectionOf(file, sections.image), image, o.only, o.codec, say, (f) => { imageFault = f; });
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

async function place(o: FilesOrder & { t: "place" }): Promise<{ complete: boolean }> {
	// One version of the file for all: the one that the user said yes to.
	const { to, image, file } = o, base = await openBase(file), ref = diskRef(to), { sections } = await readEnvelope(file);
	if (imageOf(base.head.identity) !== image.digest || o.only && !sections.image) throw new CodedError("disk-other", "the disk in the file lies on another image");
	const complete = o.only && await takeImage(sectionOf(file, sections.image!), image, true, o.codec, progress(sections.image!.bytes));
	const { disk } = await LayerDisk.open(await diskHome(ref, { create: true }), { ...ref, create: true, size: 0 }, base);
	await disk.stop();
	return { complete };
}

const isDir = (h: FileSystemHandle): h is FileSystemDirectoryHandle => h.kind === "directory";

/** Look in the folder, and in the directories that the page makes for copies. */
async function find(dir: FileSystemDirectoryHandle): Promise<FoundCopy[]> {
	const out: FoundCopy[] = [], look = async (d: FileSystemDirectoryHandle, at: string) => {
		const indexes = await copiesIn(userDir(d)), choices: About[] = [];
		let first: typeof indexes[number] | undefined;
		for (const x of indexes) {
			try {
				choices.push(readAbout(x.about));
				first ??= x;
			} catch {
				// An invalid description must not hide a usable fallback.
			}
		}
		if (first) out.push({ at, saved: first.saved, bytes: first.ckpt.bytes + first.segments.reduce((n, s) => n + s.pieces.at(-1)!.to, 0), about: choices[0]!, choices });
		else if (indexes.length) throw new CodedError("disk-damaged", "the copy has no valid machine description");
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
	const ref = diskRef(o.to), dir = o.at ? await o.dir.getDirectoryHandle(o.at) : o.dir;
	const home = await diskHome(ref, { create: true });
	const result = await restoreCopyImage(home, ref, dir, async (file, about) => {
		if (!o.allowed.some((x) => x.image === about.image && x.system === about.system)) throw new CodedError("content-missing", "the site cannot start this system");
		const image = await describe(file, progress(file.size));
		if (image.digest !== about.image) throw new CodedError("content-damaged", "the system image changed");
		const named: Named = { ...image, role: "image", need: "offline", files: [] };
		if (!await takeImage(file, named, true, o.codec, progress(file.size))) throw new CodedError("disk-in-use", "the image could not be kept");
		return image;
	}, (done, all) => (say ??= progress(all))(done));
	await switchDisk(home, ref, result.staged.dir);
	return { about: result.about, saved: result.saved, older: result.older, image: result.image };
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
	const store = await openStore(p, codec);
	try {
		return holdsAll(store, p);
	} finally {
		store.close();
	}
}

const run = (o: FilesOrder): Promise<FilesAnswer[keyof FilesAnswer]> =>
	o.t === "look" ? readEnvelope(o.file) : o.t === "hash" ? hash(o.file) : o.t === "has" ? has(o.image, o.codec) : o.t === "place" ? place(o) : o.t === "find" ? find(o.dir) : o.t === "unfold" ? unfold(o) : write(o);

scope.onmessage = ({ data }) => {
	run(data).then((answer) => scope.postMessage({ t: "done", answer }), (e) => scope.postMessage({ t: "error", error: faultOf(e) }));
};
