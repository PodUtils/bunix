// SPDX-License-Identifier: 0BSD
// A folder of the user in memory for swarm-folder.ts, with the faults that a test plants, and a look at its files without the code under test.

import { createHash } from "node:crypto";
import type { CopyIndex, UserDir } from "../src/folder-copy.ts";
import { BLOCK } from "./history.ts";

export const slots = ["index-a.json", "index-b.json"];
export const plant = Number(process.env.PLANT ?? 0);
export type Files = Map<string, Uint8Array>;
export type Hook = (op: string, file: string) => Promise<void>;
export const quiet: Hook = async () => {};
export const failure = (name: string, message: string) => Object.assign(new Error(message), { name });

export function requireThat(ok: unknown, why: string): asserts ok {
	if (!ok) throw new Error(why);
}

export function equal(a: Uint8Array | undefined, b: Uint8Array | undefined) {
	if (!a || !b) return a === b;
	return a.length === b.length && Buffer.compare(a, b) === 0;
}

export function compare(actual: Uint8Array, expected: Uint8Array, where: string) {
	requireThat(actual.length === expected.length, `${where} length ${actual.length}, expected ${expected.length}`);
	if (Buffer.compare(actual, expected) === 0) return;
	const i = actual.findIndex((v, at) => v !== expected[at]);
	throw new Error(`${where} block ${Math.floor(i / BLOCK)} byte ${i % BLOCK} gives ${actual[i]}, expected ${expected[i]}`);
}

// Values in these maps are immutable. A saved directory listing can therefore
// share them with the live drive, including while another handle has a swap open.
export class Folder {
	files: Files = new Map();
	personal: Files = new Map();

	add(name: string, bytes: Uint8Array) {
		this.personal.set(name, bytes.slice());
		this.files.set(name, bytes.slice());
	}

	checkPersonal() {
		for (const [name, bytes] of this.personal) {
			requireThat(equal(this.files.get(name), bytes), `unrelated file changed or disappeared: ${name}`);
		}
	}

	snapshot() {
		const f = new Folder();
		f.files = new Map(this.files);
		f.personal = new Map(this.personal);
		return f;
	}

	handle(call: Hook = quiet): UserDir {
		const files = this.files;
		return {
			list: async () => {
				await call("list", "");
				return [...files.keys()];
			},
			size: async (name) => {
				await call("size", name);
				return files.get(name)?.length ?? null;
			},
			read: async (name, at, n) => {
				await call("read", name);
				const data = files.get(name);
				if (!data) throw failure("NotFoundError", name);
				return data.slice(at, at + n);
			},
			write: async (name, pieces) => {
				await call("createWritable", name);
				const swap: Uint8Array[] = [];
				for await (const bytes of pieces) {
					await call("write", name);
					swap.push(bytes.slice());
					if (plant === 4 && slots.includes(name)) files.set(name, Buffer.concat(swap));
				}
				await call("close", name);
				const bytes = Buffer.concat(swap);
				if (plant === 1 && slots.includes(name)) return;
				if (plant === 2 && name.startsWith("ckpt-") && bytes.length) bytes[0]! ^= 1;
				files.set(name, bytes);
				if (plant === 3) files.delete("seg-2024.bin");
			},
			remove: async (name) => {
				await call("remove", name);
				files.delete(name);
			},
		};
	}
}

// Check the on-medium bytes independently of copiesIn(), stageCopy() and
// their shared reader. In particular an omitted or damaged index does not
// occupy a place in stageCopy's list when it computes the "older" flag.
export function chain(bytes: Uint8Array) {
	const h = createHash("sha256");
	for (let at = 0; at < bytes.length; at += 1048576) {
		h.update(createHash("sha256").update(bytes.subarray(at, at + 1048576)).digest());
	}
	return h.digest("hex");
}

export function indices(f: Folder) {
	const found: CopyIndex[] = [];
	for (const slot of slots) {
		const bytes = f.files.get(slot);
		if (!bytes) continue;
		const newline = bytes.indexOf(10);
		if (newline < 0) continue;
		const body = bytes.subarray(newline + 1);
		if (Buffer.from(bytes.subarray(0, newline)).toString("utf8") !== `bunix copy ${chain(body)}`) continue;
		found.push(JSON.parse(Buffer.from(body).toString("utf8")));
	}
	return found.sort((a, b) => b.seq - a.seq);
}

export function intact(f: Folder, x: CopyIndex) {
	const good = (file: string, bytes: number, hash: string) => {
		const b = f.files.get(file);
		return b !== undefined && b.length === bytes && chain(b) === hash;
	};
	return good(x.ckpt.file, x.ckpt.bytes, x.ckpt.hash) && x.segments.every(
		s => s.pieces.every(p => good(p.file, p.to - p.from, p.hash)),
	);
}
