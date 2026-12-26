// SPDX-License-Identifier: 0BSD
// Work on the files of machines that do not run. A saved file becomes a new
// machine in a place of its own, and the reader that checks the file is the
// one that writes it. Only when all is there, the page makes the machine
// known (machines.ts). So a bad file, a full drive or a closed tab never
// harms a machine that is there.

import { BLOCK, CLUSTER, CLUSTER_BLOCKS, CURRENT, popcount } from "../../disk/src/format.ts";
import { fix, type Fixed } from "../../disk/src/moment.ts";
import { opfsHome } from "../../disk/src/opfs.ts";
import { openDisk } from "../../disk/src/home.ts";
import { importDisk } from "../../disk/src/image.ts";
import { diskDir, diskHome } from "../../disk/src/place.ts";
import { ChunkStore } from "../../mem/src/chunkstore.ts";
import { Codec } from "../../mem/src/codec.ts";
import { CodedError, faultOf, type Fault } from "../../mem/src/codes.ts";
import { chunkIsRight } from "../../mem/src/image-source.ts";
import { opfsDir, storageRoot } from "../../mem/src/files.ts";
import { listName } from "../../mem/src/image.ts";
import { freeSpace } from "./checks.ts";
import { BUCKET, placeOf } from "./content.ts";
import { readEnvelope, sectionOf, type Head, type Section } from "./envelope.ts";
import { describe, type Described } from "./image-hash.ts";
import { holdsAll, keepImage } from "./image-store.ts";
import { dropImport, holdImport, volumeFile } from "./import-files.ts";
import type { Volume } from "./import-run.ts";
import { baseOf, diskRef, sameBase, type Base, type MachineId } from "./machines.ts";
import { base64Bytes, type Named } from "./release.ts";
import { MAX_LAYERS, sameList, validLayers } from "../systems/layers.ts";

export type FilesOrder =
	/** Read only the head: what the file is, and what it needs. */
	| { t: "look"; file: Blob }
	/** Read the image and the layers in the file, and compute their hashes and the hashes of their chunks. */
	| { t: "hash"; file: Blob }
	/** Keep the volumes of an import (import-files.ts). */
	| { t: "volumes"; place: string; volumes: Volume[]; codec: ArrayBuffer }
	/** Check private system volumes before opening the guest. The list starts with its base. */
	| { t: "check-own"; base: Named[]; codec: ArrayBuffer }
	/** Export a copy of the stopped local data disk as a sparse ext4 image in a tar file. */
	| { t: "save-own-data"; machine: MachineId; base: Base; to: FileSystemFileHandle }
	/** Restore private volumes from a whole backup. */
	| { t: "repair-own"; base: Named[]; codec: ArrayBuffer; file: Blob }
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
	look: Head;
	hash: Described[];
	/** The base and the layers, in their order. All of them are in the image store. */
	volumes: Described[];
	"check-own": { index: number; digest: string; reason: "missing" | "damaged" | "incomplete" } | null;
	"repair-own": boolean;
	"save-own-data": true;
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

async function takeImage(from: Blob, image: Named, only: boolean, codec: ArrayBuffer, say: (done: number) => void, bad?: (f: Fault) => void): Promise<boolean> {
	const store = await openStore(image, codec);
	try {
		if (image.own && store.id?.sha256 === image.digest) {
			if (store.id.size !== image.bytes) await store.reset({ sha256: image.digest, size: image.bytes });
			else await checkedVolume(store, image, true);
		}
		return await keepImage(from, image, store, only, say, bad);
	} finally {
		store.close();
	}
}

const isBase = (b: Base, list: Named[]): boolean => sameList([b.image, ...b.layers], list.map((p) => p.digest));

async function write(o: FilesOrder & { t: "write" }): Promise<FilesAnswer["write"]> {
	const { file, to } = o, { about, sections } = await readEnvelope(file), say = progress(file.size), ref = diskRef(to);
	const base = { image: about.image, layers: about.layers ?? [] }, inFile = imagesIn(sections);
	if (!isBase(base, o.base) || o.only && !inFile.length) throw new CodedError("disk-other", "the file has another image now");
	let done = 0, complete = inFile.length > 0, imageFault: Fault | undefined;
	for (const [i, s] of inFile.entries()) {
		if (!await takeImage(sectionOf(file, s), o.base[i]!, o.only, o.codec, (n) => say(done + n), (f) => { imageFault = f; })) complete = false;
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
	if (p.own) return (await checkOwn([p], codec)) === null;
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

/** Locate a store without creating it. */
async function volumeDirectory(p: Named) {
	let dir = await storageRoot(BUCKET);
	try {
		for (const name of placeOf(p).split("/")) dir = await dir.getDirectoryHandle(name);
		return dir;
	} catch (e) {
		if ((e as Error).name === "NotFoundError") return null;
		throw e;
	}
}

/** The least additional space for volume data. An interrupted store can contain only a prefix. */
async function volumeGrowth(p: Named): Promise<number> {
	const dir = await volumeDirectory(p);
	if (!dir) return p.bytes;
	try {
		const chunks = await (await dir.getFileHandle("chunks")).getFile();
		return Math.max(0, p.bytes - chunks.size);
	} catch (e) {
		if ((e as Error).name === "NotFoundError") return p.bytes;
		throw e;
	}
}

/** Compare stored bytes with the release. Before repair, discard every wrong entry in this open store. */
async function checkedVolume(store: ChunkStore, part: Named, repair = false): Promise<boolean> {
	if (!part.chunks || store.id?.sha256 !== part.digest || store.id.size !== part.bytes) return false;
	const hashes = base64Bytes(part.chunks);
	let whole = true;
	for (let i = 0; i < store.chunks; i++) {
		if (store.load(i) && await chunkIsRight(hashes, i, store.codec.raw.subarray(0, store.length(i)))) {
			store.confirm(i);
		} else {
			if (!repair) return false;
			store.forget(i);
			whole = false;
		}
	}
	return whole;
}

async function checkOwn(base: Named[], codec: ArrayBuffer): Promise<FilesAnswer["check-own"]> {
	for (const [index, p] of base.entries()) {
		if (!p.own) continue;
		const dir = await volumeDirectory(p);
		if (!dir) return { index, digest: p.digest, reason: "missing" };
		const damaged = { index, digest: p.digest, reason: "damaged" as const };
		try {
			await dir.getFileHandle("index");
			await dir.getFileHandle("chunks");
		} catch (e) {
			if ((e as Error).name === "NotFoundError") return damaged;
			throw e;
		}
		const store = await openStore(p, codec);
		try {
			if (!await checkedVolume(store, p)) return damaged;
			// All chunks survived. Another writer or a full drive can delay the final record.
			if (!store.complete && !await store.finish()) return { index, digest: p.digest, reason: "incomplete" };
		} finally {
			store.close();
		}
	}
	return null;
}

async function repairOwn({ base, file, codec }: FilesOrder & { t: "repair-own" }): Promise<boolean> {
	const { about, sections } = await readEnvelope(file), images = imagesIn(sections);
	if (!images.length || !isBase({ image: about.image, layers: about.layers ?? [] }, base)) {
		throw new CodedError("disk-other", "choose a whole copy with the same system volumes");
	}
	// Validate all source volumes before writing the first one.
	await hash(file);
	const say = progress(images.reduce((n, s) => n + s.bytes, 0));
	let done = 0;
	for (const [i, section] of images.entries()) {
		const p = base[i]!;
		if (p.own) await navigator.locks.request(`import volume ${placeOf(p)}`, async () => {
			const store = await openStore(p, codec);
			try {
				if (await checkedVolume(store, p, true)) {
					if (!store.complete) await store.finish(true);
					return;
				}
				if (store.id?.sha256 === p.digest && store.id.size !== p.bytes) await store.reset({ sha256: p.digest, size: p.bytes });
				await keepImage(sectionOf(file, section), p, store, true, n => say(done + n));
			} finally {
				store.close();
			}
		});
		done += section.bytes;
	}
	return (await checkOwn(base, codec)) === null;
}

/** Put the volumes of an import into the image store. */
async function keepVolumes({ place, volumes, codec }: FilesOrder & { t: "volumes" }): Promise<Described[]> {
	if (!Array.isArray(volumes) || !volumes.length || volumes.length > MAX_LAYERS + 1) throw new CodedError("content-damaged", "the system volume count is invalid");
	const files = await Promise.all(volumes.map((_, n) => volumeFile(place, n))), say = progress(files.reduce((n, f) => n + f.size, 0) * 2), out: Described[] = [];
	let done = 0;
	for (const [i, f] of files.entries()) {
		const expected = volumes[i];
		if (f.size !== expected?.bytes) throw new CodedError("content-damaged", "the staged system volume has the wrong size");
		const part = await describe(f, (b) => say(done + b));
		if (part.digest !== expected.sha256) throw new CodedError("content-damaged", "the staged system volume differs from the maker output");
		out.push(part);
		done += f.size;
	}
	if (!validLayers(out.slice(1).map(p => p.digest), out[0]!.digest)) throw new CodedError("content-damaged", "the system volume list is invalid");
	const parts: Named[] = out.map((v, i) => ({ ...v, own: true, role: i ? "layer" : "image", need: "offline", files: [] }));
	let need = 0;
	for (const p of parts) need += await volumeGrowth(p);
	if (need) {
		const room = await freeSpace(need);
		if (room !== null && room < need) throw new CodedError("disk-full", "there is not enough room to keep the system volumes");
	}
	for (const [i, p] of parts.entries()) {
		await navigator.locks.request(`import volume ${placeOf(p)}`, async () => {
			await takeImage(files[i]!, p, true, codec, (b) => say(done + b));
		});
		done += p.bytes;
	}
	return out;
}

async function copyFile(from: FileSystemFileHandle, to: FileSystemDirectoryHandle): Promise<void> {
	const file = await from.getFile(), out = await to.getFileHandle(from.name, { create: true });
	await file.stream().pipeTo(await out.createWritable());
}

/** Open a private copy. Let the disk reader select the current generation before copying its files. */
async function openRecoveryDisk(ref: ReturnType<typeof diskRef>, work: FileSystemDirectoryHandle) {
	const { dir } = await diskDir(ref), home = opfsHome(work, { flushWorker: false, syncNames: false });
	await copyFile(await dir.getFileHandle(CURRENT), work);
	let copied = false;
	return openDisk({
		...home,
		// Before selection, the reader checks for an unfinished import. After selection it cleans only the copy.
		dirs: () => copied ? home.dirs() : opfsHome(dir).dirs(),
		async dir(name, create) {
			if (create) throw new CodedError("disk-damaged", "recovery needs an existing disk");
			const source = await dir.getDirectoryHandle(name);
			const copy = await work.getDirectoryHandle(name, { create: true });
			for await (const entry of (source as FileSystemDirectoryHandle & { values(): AsyncIterable<FileSystemHandle> }).values()) {
				if (entry.kind === "file") await copyFile(entry as FileSystemFileHandle, copy);
			}
			copied = true;
			return home.dir(name, false);
		},
	}, { ...ref, size: 0 });
}

const ascii = new TextEncoder();
const sector = (size: number) => Math.ceil(size / 512) * 512;

/** The size field of a tar header allows 11 octal digits. GNU tar also accepts base 256. */
function tarHeader(name: string, type: string, size: number): Uint8Array<ArrayBuffer> {
	const h = new Uint8Array(512);
	const field = (at: number, value: string) => h.set(ascii.encode(value), at);
	field(0, name);
	field(100, "0000600"); field(108, "0000000"); field(116, "0000000");
	if (size < 8 ** 11) field(124, size.toString(8).padStart(11, "0"));
	else {
		h[124] = 0x80;
		new DataView(h.buffer).setBigUint64(128, BigInt(size));
	}
	field(136, "00000000000"); field(148, "        "); field(156, type);
	field(257, "ustar"); field(263, "00");
	field(148, h.reduce((sum, b) => sum + b, 0).toString(8).padStart(6, "0") + "\0 ");
	return h;
}

function pax(key: string, value: string): string {
	const field = ` ${key}=${value}\n`;
	let n = field.length + 1;
	while (n !== field.length + String(n).length) n = field.length + String(n).length;
	return n + field;
}

/** Each line pair gives the offset and length of a run of mapped blocks. */
function* sparseEntries(d: Fixed): Generator<string> {
	let start = 0, end = 0;
	for (const { c, parts } of d.parts()) {
		const mask = parts.reduce((bits, p) => bits | p.mask, 0);
		for (let i = 0; i < CLUSTER_BLOCKS; i++) {
			if (!(mask & (1 << i))) continue;
			const at = c * CLUSTER + i * BLOCK;
			if (at !== end) {
				if (end > start) yield `${start}\n${end - start}\n`;
				start = at;
			}
			end = at + BLOCK;
		}
	}
	if (end > start) yield `${start}\n${end - start}\n`;
	yield `${d.size}\n0\n`;
}

/** GNU sparse tar 1.0. The data follows the map in disk order. */
async function writeDataImage(d: Fixed, out: FileSystemWritableFileStream): Promise<void> {
	// Size the map before the header. A fragmented disk can have millions of runs.
	let count = 0, mapBytes = 0;
	for (const entry of sparseEntries(d)) {
		count++;
		mapBytes += entry.length;
	}
	let batch = count + "\n";
	mapBytes += batch.length;
	const used = d.blocks * BLOCK;
	const meta = ascii.encode(pax("GNU.sparse.major", "1") + pax("GNU.sparse.minor", "0") +
		pax("GNU.sparse.name", "data.img") + pax("GNU.sparse.realsize", String(d.size)));
	await out.write(tarHeader("PaxHeaders/data.img", "x", meta.length));
	await out.write(meta);
	await out.write(new Uint8Array(sector(meta.length) - meta.length));
	await out.write(tarHeader("GNUSparseFile/data.img", "0", sector(mapBytes) + used));
	for (const entry of sparseEntries(d)) {
		batch += entry;
		if (batch.length >= 16 * 1024) {
			await out.write(ascii.encode(batch));
			batch = "";
		}
	}
	if (batch) await out.write(ascii.encode(batch));
	await out.write(new Uint8Array(sector(mapBytes) - mapBytes));
	const packed = new Uint8Array(CLUSTER), say = progress(used);
	let done = 0;
	for (const { c, parts } of d.parts()) {
		const bytes = popcount(await d.read(c, parts, packed)) * BLOCK;
		await out.write(packed.subarray(0, bytes));
		say(done += bytes);
	}
	if (done !== used) throw new CodedError("disk-damaged", "the data disk block count differs from its map");
	await out.write(new Uint8Array(1024));
}

async function saveOwnData(o: FilesOrder & { t: "save-own-data" }): Promise<true> {
	const place = crypto.randomUUID(), ref = diskRef(o.machine);
	return holdImport(place, async () => {
		const root = await storageRoot(BUCKET) as unknown as FileSystemDirectoryHandle;
		const imports = await root.getDirectoryHandle("imports", { create: true });
		const work = await imports.getDirectoryHandle(place, { create: true });
		try {
			const { disk } = await openRecoveryDisk(ref, work);
			try {
				const base = baseOf(disk.super.identity);
				if (!base || !sameBase(base, o.base)) throw new CodedError("disk-other", "the data disk belongs to another system");
				const state = await fix(disk);
				try {
					const out = await o.to.createWritable({ mode: "exclusive" } as FileSystemCreateWritableOptions);
					try {
						if ((await o.to.getFile()).size) throw new CodedError("state", "choose a new file for the data disk");
						await writeDataImage(state, out);
						await out.close();
					} catch (e) {
						await out.abort().catch(() => {});
						throw e;
					}
				} finally { state.end(); }
			} finally { disk.close(); }
		} finally { await dropImport(place); }
		return true as const;
	});
}

const run = (o: FilesOrder): Promise<FilesAnswer[keyof FilesAnswer]> =>
	o.t === "save-own-data" ? saveOwnData(o) : o.t === "check-own" ? checkOwn(o.base, o.codec) : o.t === "repair-own" ? repairOwn(o) :
	o.t === "look" ? readEnvelope(o.file) : o.t === "hash" ? hash(o.file) : o.t === "has" ? hasAll(o.base, o.codec) : o.t === "volumes" ? keepVolumes(o) : write(o);

scope.onmessage = ({ data }) => {
	run(data).then((answer) => scope.postMessage({ t: "done", answer }), (e) => scope.postMessage({ t: "error", error: faultOf(e) }));
};
