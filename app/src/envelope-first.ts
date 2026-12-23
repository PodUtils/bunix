// SPDX-License-Identifier: 0BSD
// The files that the first public version of the page saved ("BUNIX-1"):
//
//   8 bytes  "BUNIX-1\n"
//   u32      length of the head
//   head     JSON
//   then the sections in the order of the head: parts of the release, each
//   with its length, and as the last one the disk (disk/, format "pack")
//
// Such a file can hold the kernel, the scripts and the release of the page
// that saved it. That page ran them. This one passes over them: it takes the
// disk, the image, and the names that say what they are, and the site gives
// all else, as for a file of today (releases.ts). For a user this file can
// be the only copy of a Linux, so it must open.

import { CodedError } from "../../mem/src/codes.ts";
import { ALIGN, readAbout, readEnvelope, type Head } from "./envelope.ts";
import { digestOf, isDigest } from "./release.ts";

const MAGIC = "BUNIX-1\n", HEAD_MOST = 4 << 20, SECTIONS_MOST = 64;

type Fields = Record<string, unknown>;
const bad = (why: string) => new CodedError("content-damaged", why);

function object(x: unknown, what: string): Fields {
	if (typeof x !== "object" || x === null || Array.isArray(x)) throw bad(what);
	return x as Fields;
}
/** A field of the object itself, never of its prototype. */
const own = (o: Fields, name: string): Fields => object(Object.hasOwn(o, name) ? o[name] : null, name);

/** Read what a saved file is, of whatever version. The sections are where the page finds the disk and the image. */
export async function readSaved(file: Blob): Promise<Head> {
	const start = new Uint8Array(await file.slice(0, 12).arrayBuffer());
	if (start.length < 12 || new TextDecoder("latin1").decode(start.subarray(0, 8)) !== MAGIC) return readEnvelope(file);
	const n = new DataView(start.buffer).getUint32(8, true);
	if (n > HEAD_MOST || 12 + n > file.size) throw bad("the file is not complete");
	let json: unknown;
	try {
		json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await file.slice(12, 12 + n).arrayBuffer()));
	} catch {
		throw bad("the head is not the JSON that a save writes");
	}
	return first(file, object(json, "the head"), 12 + n);
}

async function first(file: Blob, h: Fields, end: number): Promise<Head> {
	const { system, saved, machine, sections } = h, release = own(h, "release");
	if (h.format !== 1 || typeof system !== "string" || !Array.isArray(sections) || sections.length > SECTIONS_MOST) throw bad("the head");
	const about = readAbout({ saved, machine, system, image: own(own(release, "systems"), system).image, release: await digestOf(new TextEncoder().encode(JSON.stringify(release))) });
	const place = async (at: number, bytes: number) => ({ at, bytes, start: await digestOf(await file.slice(at, at + Math.min(ALIGN, bytes)).arrayBuffer()) });
	let at = end, image: Head["sections"]["image"];
	for (const x of sections.slice(0, -1)) {
		const { part, files } = object(x, "a section");
		if (!isDigest(part) || !Array.isArray(files)) throw bad("a section");
		let bytes = 0;
		for (const f of files) {
			const size: unknown = Array.isArray(f) ? f[1] : null;
			if (!Number.isSafeInteger(size) || (size as number) < 0 || (bytes += size as number) > file.size - at) throw bad("the file is not complete");
		}
		if (part === about.image) {
			if (image || !bytes) throw bad("the image");
			image = await place(at, bytes);
		}
		at += bytes;
	}
	if (object(sections.at(-1), "the last section").disk !== "pack" || at >= file.size) throw bad("the file has no disk");
	// The disk knows its own end (importDisk), so a file that was cut is found when it is read.
	return { about, sections: { ...(image ? { image } : {}), disk: await place(at, file.size - at) } };
}
