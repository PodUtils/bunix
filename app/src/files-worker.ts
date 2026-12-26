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
import { readEnvelope, sectionOf, type Head, type Section } from "./envelope.ts";
import { describe, type Described } from "./image-hash.ts";
import { holdsAll, keepImage } from "./image-store.ts";
import { volumeFile } from "./import-files.ts";
import { baseOf, diskRef, sameBase, type MachineId } from "./machines.ts";
import { base64Bytes, type Named } from "./release.ts";
import { sameList } from "../systems/layers.ts";

import { findCopies, unfold, type FolderCopy } from "./folder-restore.ts";

export type FilesOrder =
	| { t: "find"; dir: FileSystemDirectoryHandle }
	| { t: "unfold"; copy: FolderCopy; to: MachineId; codec: ArrayBuffer }
	/** Read only the head: what the file is, and what it needs. */
	| { t: "look"; file: Blob }
	/** Read the image and the layers in the file, and compute their hashes and the hashes of their chunks. */
	| { t: "hash"; file: Blob }
	/** Keep the volumes of an import (import-files.ts). */
	| { t: "volumes"; place: string; count: number; codec: ArrayBuffer }
	/** Whether the whole image and the layers after it in the list are on the disk, and each chunk of them can be read. */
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
	find: FolderCopy[];
	unfold: Awaited<ReturnType<typeof unfold>>;
	look: Head;
	hash: Described[];
	/** The base and the layers, in their order. All of them are in the image store. */
	volumes: Described[];
	has: boolean;
	/** Whether the whole base is on the disk now. */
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
	const { file, to } = o, { about, sections } = await readEnvelope(file), say = progress(file.size), ref = diskRef(to);
	const base = { image: about.image, layers: about.layers ?? [] }, inFile = imagesIn(sections);
	if (!sameList([base.image, ...base.layers], o.base.map((p) => p.digest)) || o.only && !inFile.length) throw new CodedError("disk-other", "the file has another image now");
	let done = 0, complete = inFile.length > 0, imageFault: Fault | undefined;
	for (const [i, s] of inFile.entries()) {
		const p = o.base[i]!, store = await openStore(p, o.codec);
		try {
			if (!await keepImage(sectionOf(file, s), p, store, o.only, (n) => say(done + n), (f) => { imageFault = f; })) complete = false;
		} finally {
			store.close();
		}
		done += s.bytes;
	}
	const { disk } = await openDisk(await diskHome(ref, { create: true }), { ...ref, create: true, size: 0 }, { make: async (d) => {
		await importDisk(d, sectionOf(file, sections.disk).stream(), { machine: to, onProgress: (n) => say(done + n) });
		// The changes on the disk lie on an image, and only the disk itself says which.
		const own = baseOf(d.super.identity);
		if (!own || !sameBase(own, base)) throw new CodedError("disk-other", "the disk lies on another image than the file says");
	} });
	await disk.stop();
	return { complete, imageFault };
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
	const store = await openStore(p, codec);
	try {
		return holdsAll(store, p);
	} finally {
		store.close();
	}
}

async function hasAll(base: Named[], codec: ArrayBuffer): Promise<boolean> {
	for (const p of base) if (!(await has(p, codec))) return false;
	return true;
}

/** Put the volumes of an import into the image store. */
async function keepVolumes({ place, count, codec }: FilesOrder & { t: "volumes" }): Promise<Described[]> {
	const files = await Promise.all(Array.from({ length: count }, (_, n) => volumeFile(place, n))), say = progress(files.reduce((n, f) => n + f.size, 0) * 2), out: Described[] = [];
	let done = 0;
	for (const [n, f] of files.entries()) {
		const v = await describe(f, (b) => say(done + b)), p: Named = { ...v, role: n ? "layer" : "image", need: "offline", files: [] }, store = await openStore(p, codec);
		done += f.size;
		try {
			await keepImage(f, p, store, true, (b) => say(done + b));
		} finally {
			store.close();
		}
		done += f.size;
		out.push(v);
	}
	return out;
}

async function restore(o: FilesOrder & { t: "unfold" }): Promise<FilesAnswer["unfold"]> {
	let total = -1, say = progress(total);
	return unfold(o.to, o.copy, async (file, image, layer) => {
		const named: Named = { ...image, role: layer ? "layer" : "image", need: "offline", files: [] };
		const store = await openStore(named, o.codec);
		try {
			if (!await keepImage(file, named, store, true, progress(file.size))) throw new CodedError("disk-in-use", "the image could not be kept");
		} finally {
			store.close();
		}
	}, (done, bytes) => {
		if (bytes !== total) { total = bytes; say = progress(total); }
		say(done);
	});
}

function run(o: FilesOrder): Promise<FilesAnswer[keyof FilesAnswer]> {
	switch (o.t) {
		case "find": return findCopies(o.dir);
		case "unfold": return restore(o);
		case "look": return readEnvelope(o.file);
		case "hash": return hash(o.file);
		case "has": return hasAll(o.base, o.codec);
		case "volumes": return keepVolumes(o);
		case "write": return write(o);
	}
}

scope.onmessage = ({ data }) => {
	run(data).then((answer) => scope.postMessage({ t: "done", answer }), (e) => scope.postMessage({ t: "error", error: faultOf(e) }));
};
