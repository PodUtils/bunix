// SPDX-License-Identifier: 0BSD
// Saved files as a stranger can make them: a correct tail around a head and
// sections that say what the test wants.

import { createHash } from "node:crypto";
import { ALIGN, START, TAIL } from "../src/envelope.ts";

export interface Forged {
	magic?: string;
	/** An object, or the bytes themselves. */
	head: unknown;
	/** The content of the sections, one after the other. */
	body?: Uint8Array[];
	version?: number;
	refuse?: number;
	/** The length of the head, and that of the file, as the tail says it. */
	headBytes?: number;
	fileBytes?: bigint;
}

/** The place of each piece of `body` in a forged file, with the hash of its first bytes. */
export function places(body: Uint8Array[]): { at: number; bytes: number; start: string }[] {
	let next = ALIGN;
	return body.map((b) => {
		const at = next;
		next += Math.ceil(b.length / ALIGN) * ALIGN;
		return { at, bytes: b.length, start: createHash("sha256").update(b.subarray(0, START)).digest("hex") };
	});
}

export function forge(f: Forged): Uint8Array<ArrayBuffer> {
	const body = f.body ?? [], at = places(body), end = at.length ? at.at(-1)!.at + body.at(-1)!.length : ALIGN;
	const head = f.head instanceof Uint8Array ? f.head : new TextEncoder().encode(JSON.stringify(f.head)), out = new Uint8Array(end + head.length + TAIL), dv = new DataView(out.buffer, end + head.length);
	out.set(new TextEncoder().encode(f.magic ?? "BUNIX-2\n"));
	body.forEach((b, i) => out.set(b, at[i]!.at));
	out.set(head, end);
	out.set(new TextEncoder().encode("BUNIXEND"), end + head.length);
	[f.version ?? 1, f.refuse ?? 0, 0, f.headBytes ?? head.length].forEach((v, i) => dv.setUint32(8 + 4 * i, v, true));
	dv.setBigUint64(24, f.fileBytes ?? BigInt(out.length), true);
	out.set(createHash("sha256").update(out.subarray(end + head.length, end + head.length + 32)).update(head).digest(), end + head.length + 32);
	return out;
}

/** A file as the first public version of the page wrote it (envelope-first.ts). `code`: what it brings as the scripts of its release. `image`: the whole image. */
export function forgeFirst(about: { saved: number; machine: object; system: string; image: string }, disk: Uint8Array, code: string, image?: Uint8Array, more: object = {}): Uint8Array<ArrayBuffer> {
	const js = new TextEncoder().encode(code), d = createHash("sha256").update(js).digest("hex"), { saved, machine, system } = about;
	const release = { format: 1, title: "x", system, systems: { [system]: { title: "x", kernel: d, runtime: d, image: about.image, golden: null, packs: [], protocol: 2, cmdline: "init=/bin/sh" } }, parts: { [d]: { role: "runtime", files: ["vm-worker.js"], bytes: js.length }, [about.image]: { role: "image" } } };
	const head = new TextEncoder().encode(JSON.stringify({ format: 1, saved, machine, system, release, sections: [{ part: d, files: [["vm-worker.js", js.length]] }, ...(image ? [{ part: about.image, files: [["whole", image.length]] }] : []), { disk: "pack" }], needs: [], ...more }));
	const out = new Uint8Array(Buffer.concat([new TextEncoder().encode("BUNIX-1\n"), new Uint8Array(4), head, js, ...(image ? [image] : []), disk]));
	new DataView(out.buffer).setUint32(8, head.length, true);
	return out;
}
