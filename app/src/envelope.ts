// SPDX-License-Identifier: 0BSD
// A saved machine as one file. The file says what is in it, and what it
// needs that is not in it:
//
//   8 bytes  "BUNIX-1\n"
//   u32      length of the head
//   32 bytes SHA-256 of the head
//   head     JSON (Head)
//   then the sections in the order of the head: the image, if it is in the
//   file (its length is known), and as the last one the disk (disk/, format
//   "pack", which knows its own end)
//
// With the image in it, the file opens on any site of Bunix, also when the
// site that made it is gone. Without it the file is small, and the site that
// opens it must have this image.
//
// A file never brings a program for the page: the kernel and the scripts are
// always those of the site that opens it. They run where all machines of this
// browser are, and a file can come from anybody.
//
// The file has all files of the machine, also its keys. It does not have the
// memory, so programs that run are not in it.

import { exportDisk } from "../../disk/src/image.ts";
import type { SegDisk } from "../../disk/src/disk.ts";
import { CodedError } from "../../mem/src/codes.ts";
import type { CachedImage } from "../../mem/src/image.ts";
import type { MachineId } from "./machines.ts";
import { Taker } from "./golden.ts";
import { parseRelease, type Digest, type Release } from "./release.ts";

export const MAGIC = "BUNIX-1\n";
const HEAD_MOST = 4 << 20;

export interface Head {
	format: 1;
	/** ms since the epoch. */
	saved: number;
	machine: { id: MachineId; created: number; memoryMiB: number | null };
	system: string;
	release: Release;
	sections: ({ image: Digest; bytes: number } | { disk: "pack" })[];
}

export interface SaveOrder {
	to: FileSystemFileHandle;
	head: Omit<Head, "sections" | "format">;
	/** Put the image in the file too. */
	whole: boolean;
}

const FIRST = 44;
const sha256 = async (b: Uint8Array<ArrayBuffer>) => new Uint8Array(await crypto.subtle.digest("SHA-256", b));

async function first(h: Head): Promise<Uint8Array<ArrayBuffer>> {
	const json = new TextEncoder().encode(JSON.stringify(h)), b = new Uint8Array(FIRST + json.length);
	b.set(new TextEncoder().encode(MAGIC));
	new DataView(b.buffer).setUint32(8, json.length, true);
	b.set(await sha256(json), 12);
	b.set(json, FIRST);
	return b;
}

/** Write the machine to a file, from the kernel's worker, while Linux runs. The disk is that of one moment. */
export async function saveTo(o: SaveOrder, disk: SegDisk, image: CachedImage | null, onProgress: (done: number, all: number) => void): Promise<void> {
	const whole = o.whole && image, digest = o.head.release.systems[o.head.system]!.image;
	if (whole && !image.store.complete) throw new CodedError("content-offline", "the image is not complete yet");
	const head: Head = { format: 1, ...o.head, sections: [...(whole ? [{ image: digest, bytes: image.size }] : []), { disk: "pack" }] };
	const out = await o.to.createWritable(), start = whole ? image.size : 0;
	try {
		await out.write(await first(head));
		if (whole) for (let at = 0; at < image.size;) {
			const b = new Uint8Array(Math.min(1 << 20, image.size - at));
			await image.read(at, [b]);
			await out.write(b);
			at += b.length;
			onProgress(at, start);
		}
		let last = 0;
		await exportDisk(disk, { format: "pack", onProgress: (done, all) => {
			if (done < all && performance.now() - last < 200) return;
			last = performance.now();
			onProgress(start + done, start + all);
		} }).pipeTo(out);
	} catch (e) {
		await out.abort().catch(() => {});
		throw e;
	}
}

/** Read the head of a file, and give the sections after it. */
export async function openEnvelope(s: ReadableStream<Uint8Array>): Promise<{ head: Head; rest: Taker; at: number }> {
	const bad = (why: string) => new CodedError("content-damaged", why), t = new Taker(s);
	const start = await t.bytes(FIRST).catch(() => { throw bad("the file ends too early"); });
	if (new TextDecoder().decode(start.subarray(0, 8)) !== MAGIC) {
		const newer = /^BUNIX-\d+\n$/.test(new TextDecoder().decode(start.subarray(0, 8)));
		throw newer ? new CodedError("protocol", "the file is from a newer Bunix") : bad("this is not a saved Linux");
	}
	const n = new DataView(start.buffer).getUint32(8, true);
	if (n > HEAD_MOST) throw bad("the head is too long");
	const json = await t.bytes(n).catch(() => { throw bad("the file ends too early"); }), hash = await sha256(json);
	if (hash.some((x, i) => x !== start[12 + i])) throw bad("the head has wrong bytes");
	let head: Head;
	try {
		head = JSON.parse(new TextDecoder().decode(json)) as Head;
		parseRelease(JSON.stringify(head.release));
	} catch (e) {
		throw e instanceof CodedError ? e : bad(`the head: ${(e as Error).message}`);
	}
	if (head.format !== 1) throw new CodedError("protocol", `format ${head.format}`);
	const image = head.release.systems[head.system]?.image, p = image ? head.release.parts[image] : null, [x, y, more] = head.sections;
	const disk = y ?? x, whole = y ? x : null;
	if (!p?.chunks || more || !disk || !("disk" in disk) || disk.disk !== "pack" || whole && (!("image" in whole) || whole.image !== image || whole.bytes !== p.bytes)) throw bad("the list of sections");
	return { head, rest: t, at: FIRST + n };
}
