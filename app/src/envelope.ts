// SPDX-License-Identifier: 0BSD
// A saved machine as one file. It has data and no programs for the page:
//
//   0         8 bytes "BUNIX-2\n", then zeros
//   sections  each one starts at a multiple of 4096 and has no wrapper
//   head      JSON (Head)
//   tail      the last 64 bytes: 8 bytes "BUNIXEND", then u32 version,
//             u32 features to refuse (1: there are layers), u32 features to ignore, u32 length of
//             the head, u64 length of the file, and the SHA-256 of these 32
//             bytes and the head
//
// The tail is at the end, so that a stream can write the file, a file that is
// cut is found before anything is read, and a file of the user can be read in
// place.
//
//   disk    the disk as disk/ exports it (pack.ts). It has a hash for each
//           record, and it is what counts
//   index   where each cluster is in it (pack-file.ts): only a help for a
//           reader in place, which compares it with the disk
//   image   the base image. Without it, the site that opens the file must
//           have this image
//   layer   one for each layer over the image, in their order. All of them
//           are there when the image is, and none without it
//
// Rules for later forms, which hold for each reader from the first beta on:
// a reader skips a section of a kind that it does not know, and refuses the
// file if that section has `must: true`. What is left after a skip is always
// a complete machine that can start from its disk. A new meaning of a kind,
// of a field or of the tail gets a new kind, or a bit in "features to
// refuse". Fields that a reader does not know mean nothing. The head is
// strict UTF-8, each name in an object is there one time, numbers are whole
// and below 2^53, and sections do not overlap and are in the order of the file.
//
// A file can come from anybody, and scripts of this page can reach all
// machines of the browser. So a file never brings a script, a kernel, an
// address, a command line or a list of hashes. It names a system, an image and layers, and
// releases.ts finds a release of the site for them. The reader makes a new
// object from the fields that it knows, each one checked.
//
// The disk has all files of the machine, also its keys. The memory is not in
// the file, so programs that run are not in it.

import { exportDisk } from "../../disk/src/image.ts";
import type { SegDisk } from "../../disk/src/disk.ts";
import type { Source } from "../../disk/src/moment.ts";
import { IndexWriter } from "../../disk/src/pack-file.ts";
import { CodedError } from "../../mem/src/codes.ts";
import type { CachedImage } from "../../mem/src/image.ts";
import { isId, type MachineId } from "./machines.ts";
import { isDigest, isSystemId, type Digest } from "./release.ts";

type Bytes = Uint8Array<ArrayBuffer>;

/** What the file says about the machine. Nobody has compared it with the disk yet. */
export interface About {
	/** ms since the epoch. */
	saved: number;
	machine: { id: MachineId; created: number; memoryMiB: number | null };
	/** The name of the system in the release. For an image that no site knows, it says how to start it: a name never gets another meaning. */
	system: string;
	/** The image that the disk lies on. */
	image: Digest;
	/** The layers between them, the lowest one first. */
	layers?: Digest[];
	/** The release that the machine had, for a report. */
	release: Digest;
}

export type Kind = "disk" | "index" | "image" | "layer";
export interface Section {
	at: number;
	bytes: number;
}
export interface Head {
	about: About;
	sections: { disk: Section; index?: Section; image?: Section; layers?: Section[] };
}

/** What a save needs of a file: a stream of the browser has it. */
export interface Out {
	write(b: Bytes): Promise<void>;
}

const MAGIC = "BUNIX-2\n", END = "BUNIXEND", VERSION = 1, LAYERS = 1;
export const ALIGN = 4096, TAIL = 64;
const HEAD_MOST = 1 << 20, SECTIONS_MOST = 64;
const enc = new TextEncoder(), dec = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }), latin = new TextDecoder("latin1");
const bad = (why: string) => new CodedError("content-damaged", why);

async function hashOf(tail: Bytes, head: Bytes): Promise<Bytes> {
	const b = new Uint8Array(32 + head.length);
	b.set(tail.subarray(0, 32));
	b.set(head, 32);
	return new Uint8Array(await crypto.subtle.digest("SHA-256", b));
}

// --- write -----------------------------------------------------------------------

/**
 * Write a machine while it runs: its disk has the state of one moment. The
 * caller closes `out`, and only then the file is there. The result is the
 * index of the disk.
 */
export async function writeEnvelope(out: Out, about: About, disk: SegDisk | Source, images: readonly CachedImage[], onProgress: (done: number, all: number) => void = () => {}): Promise<Bytes> {
	if (images.some((im) => !im.store.complete)) throw new CodedError("content-offline", "the image is not complete yet");
	const sections: (Section & { kind: Kind })[] = [], before = images.reduce((n, im) => n + im.size, 0);
	let at = 0, done = 0;
	const put = async (b: Bytes) => {
		await out.write(b);
		at += b.length;
	};
	const section = async (kind: Kind, fill: () => Promise<void>) => {
		if (at % ALIGN) await put(new Uint8Array(ALIGN - at % ALIGN));
		const from = at;
		await fill();
		sections.push({ kind, at: from, bytes: at - from });
	};
	await put(enc.encode(MAGIC));
	for (const im of images) await section(im === images[0] ? "image" : "layer", async () => {
		for (let i = 0; i < im.size;) {
			const b = new Uint8Array(Math.min(1 << 20, im.size - i));
			await im.read(i, [b]);
			await put(b);
			i += b.length;
			onProgress(done += b.length, before);
		}
	});
	const index = new IndexWriter();
	await section("disk", async () => {
		const pack = exportDisk(disk, { format: "pack", onRecord: index.add, onProgress: (done, all) => onProgress(before + done, before + all) });
		for await (const b of pack as unknown as AsyncIterable<Bytes>) await put(b);
	});
	const list = index.bytes();
	await section("index", () => put(list));
	const head = enc.encode(JSON.stringify({ about, sections })), tail = new Uint8Array(TAIL), dv = new DataView(tail.buffer);
	tail.set(enc.encode(END));
	[VERSION, about.layers ? LAYERS : 0, 0, head.length].forEach((v, i) => dv.setUint32(8 + 4 * i, v, true));
	dv.setBigUint64(24, BigInt(at + head.length + TAIL), true);
	tail.set(await hashOf(tail, head), 32);
	await put(head);
	await put(tail);
	return list;
}

/** What the page gives the worker of the kernel for a save. */
export interface SaveOrder {
	to: FileSystemFileHandle;
	about: About;
	/** Put the image and its layers in the file too. */
	whole: boolean;
}

/** Write the machine to a file of the user. */
export async function saveTo(o: SaveOrder, disk: SegDisk | Source, images: readonly CachedImage[], onProgress: (done: number, all: number) => void): Promise<void> {
	if (o.whole && images.length !== 1 + (o.about.layers?.length ?? 0)) throw new CodedError("content-offline", "there is no image");
	// Two tabs can pick the same file: the second one must hear of it.
	const out = await o.to.createWritable({ mode: "exclusive" } as FileSystemCreateWritableOptions).catch((e: Error) => {
		throw e.name === "NoModificationAllowedError" ? new CodedError("disk-in-use", "another tab writes this file") : e;
	});
	let last = 0;
	try {
		await writeEnvelope(out, o.about, disk, o.whole ? images : [], (done, all) => {
			if (done < all && performance.now() - last < 200) return;
			last = performance.now();
			onProgress(done, all);
		});
		await out.close();
	} catch (e) {
		await out.abort().catch(() => {});
		throw e;
	}
	// The length and the head, from the drive.
	await readEnvelope(await o.to.getFile());
}

// --- read ------------------------------------------------------------------------

const read = async (file: Blob, from: number, to: number): Promise<Bytes> => new Uint8Array(await file.slice(from, to).arrayBuffer());

/** Read what the file is. All that is not exactly right is an error with a code, and nothing of it is used. */
export async function readEnvelope(file: Blob): Promise<Head> {
	const magic = /^BUNIX-(\d{1,4})\n$/.exec(latin.decode(await read(file, 0, 8)));
	if (!magic) throw bad("this is not a saved Linux");
	if (magic[0] !== MAGIC) throw new CodedError(Number(magic[1]) < 2 ? "release-old" : "protocol", `the file has the format ${magic[1]}`);
	if (file.size < ALIGN + TAIL || !Number.isSafeInteger(file.size)) throw bad("the file is not complete");
	const tail = await read(file, file.size - TAIL, file.size), dv = new DataView(tail.buffer);
	if (latin.decode(tail.subarray(0, 8)) !== END || dv.getBigUint64(24, true) !== BigInt(file.size)) throw bad("the file is not complete");
	const n = dv.getUint32(20, true), end = file.size - TAIL - n;
	if (n > HEAD_MOST || end < ALIGN) throw bad(`a head of ${n} bytes`);
	const json = await read(file, end, end + n), hash = await hashOf(tail, json);
	if (hash.some((x, i) => x !== tail[32 + i])) throw bad("the head has wrong bytes");
	const version = dv.getUint32(8, true), refuse = dv.getUint32(12, true);
	if (version !== VERSION || refuse & ~LAYERS) throw new CodedError("protocol", `the file has the version ${version} and the features ${refuse}`);
	let head: unknown;
	try {
		head = JSON.parse(dec.decode(json));
	} catch {
		throw bad("the head is no JSON");
	}
	const h = object(head, "the head"), about = readAbout(h.about), sections = readSections(h.sections, end), many = about.layers?.length ?? 0;
	// A page that knows no layers must refuse the file, so the bit and the list say the same.
	if (!many !== !(refuse & LAYERS) || (sections.layers?.length ?? 0) !== (sections.image ? many : 0)) throw bad("the layers");
	return { about, sections };
}

function object(x: unknown, what: string): Record<string, unknown> {
	if (typeof x !== "object" || x === null || Array.isArray(x)) throw bad(what);
	return x as Record<string, unknown>;
}
const count = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) >= 0;

/** Check the description of a machine that came from outside. The result has the known fields only. */
export function readAbout(x: unknown): About {
	const a = object(x, "about"), m = object(a.machine, "machine"), { saved, system, image, layers, release } = a, { id, created, memoryMiB = null } = m;
	if (!count(saved) || !count(created) || typeof id !== "string" || !isId(id)) throw bad("the machine");
	if (typeof system !== "string" || !isSystemId(system) || !isDigest(image) || !isDigest(release)) throw bad("the system");
	if (memoryMiB !== null && !count(memoryMiB)) throw bad("the memory");
	if (layers !== undefined && !(Array.isArray(layers) && layers.length && layers.length < SECTIONS_MOST && layers.every(isDigest) && new Set(layers).size === layers.length)) throw bad("the list of layers");
	return { saved, machine: { id, created, memoryMiB }, system, image, ...(layers ? { layers: layers as Digest[] } : {}), release };
}

function readSections(x: unknown, end: number): Head["sections"] {
	if (!Array.isArray(x) || x.length > SECTIONS_MOST) throw bad("the list of sections");
	const out: Partial<Record<"disk" | "index" | "image", Section>> = {}, layers: Section[] = [];
	let next = ALIGN;
	for (const s of x.map((s) => object(s, "a section"))) {
		const { kind, at, bytes, must } = s;
		if (typeof kind !== "string" || !count(at) || !count(bytes) || !bytes || at % ALIGN || at < next || at > end || bytes > end - at || must !== undefined && typeof must !== "boolean") throw bad("a section");
		next = at + bytes;
		if (kind === "disk" || kind === "index" || kind === "image") {
			if (out[kind]) throw bad(`two sections ${kind}`);
			out[kind] = { at, bytes };
		} else if (kind === "layer") layers.push({ at, bytes });
		else if (must) throw new CodedError("protocol", "the file has a section that this page does not know");
	}
	const { disk } = out;
	if (!disk) throw bad("the file has no disk");
	return { ...out, disk, ...(layers.length ? { layers } : {}) };
}

/** The bytes of a section. */
export const sectionOf = (file: Blob, s: Section): Blob => file.slice(s.at, s.at + s.bytes);
