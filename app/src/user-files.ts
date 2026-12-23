// SPDX-License-Identifier: 0BSD
// Native file handles for folder copies and file-backed machines.

import { copiesIn, ForeignFileError, type CopyIndex, type UserDir } from "../../disk/src/folder-copy.ts";
import { pickFile } from "./ui.ts";

type Dir = FileSystemDirectoryHandle & { entries(): AsyncIterable<[string, FileSystemHandle]> };
const missing = (e: unknown): boolean => (e as Error)?.name === "NotFoundError";
const slots = ["index-a.json", "index-b.json"];
const indexFile = (name: string): boolean => slots.includes(name);

/** Read each occupied slot on its own. A damaged or unrelated file cannot authorize a write. */
export async function copySlots(files: UserDir): Promise<Map<string, CopyIndex>> {
	const found = new Map<string, CopyIndex>();
	for (const name of slots) {
		if (await files.size(name) === null) continue;
		const [index] = await copiesIn({
			...files,
			size: (n) => n === name ? files.size(n) : Promise.resolve(null),
		});
		if (!index) throw new ForeignFileError(`${name} is occupied and cannot be identified`);
		found.set(name, index);
	}
	return found;
}

/** A folder of the user. Each update gets a new adapter. */
export function userDir(dir: FileSystemDirectoryHandle): UserDir {
	let ownership: Promise<{ indexes: Set<string>; parts: Set<string> }> | undefined;
	const beforeWrite = () => ownership ??= copySlots(files).then((found) => {
		const parts = new Set<string>();
		for (const x of found.values()) {
			parts.add(x.ckpt.file);
			for (const s of x.segments) for (const p of s.pieces) parts.add(p.file);
		}
		return { indexes: new Set(found.keys()), parts };
	});
	const files: UserDir = {
		async list() {
			const names: string[] = [];
			for await (const [n, h] of (dir as Dir).entries()) if (h.kind === "file") names.push(n);
			return names;
		},
		async size(name) {
			try {
				return (await (await dir.getFileHandle(name)).getFile()).size;
			} catch (e) {
				if (!missing(e)) throw e;
				// A drive that is away must not look like an empty folder.
				await (dir as Dir).entries()[Symbol.asyncIterator]().next();
				return null;
			}
		},
		async read(name, at, n) {
			return new Uint8Array(await (await (await dir.getFileHandle(name)).getFile()).slice(at, at + n).arrayBuffer());
		},
		async write(name, pieces) {
			const owned = await beforeWrite(), part = !indexFile(name);
			if ((part || !owned.indexes.has(name)) && await files.size(name) !== null) {
				// Rollback can ask to remove the name after a refused write.
				owned.parts.delete(name);
				throw new ForeignFileError(`${name} is already in the folder`);
			}
			const file = await dir.getFileHandle(name, { create: true });
			if (part) owned.parts.add(name);
			const w = await file.createWritable();
			try {
				for await (const p of pieces) await w.write(p as Uint8Array<ArrayBuffer>);
				await w.close();
			} catch (e) {
				await w.abort().catch(() => {});
				throw e;
			}
		},
		async remove(name) {
			if ((await beforeWrite()).parts.has(name)) await dir.removeEntry(name);
		},
		async time(name) {
			// Index times guide retention. A part can change and keep its time.
			if (!indexFile(name)) return null;
			return await dir.getFileHandle(name).then((h) => h.getFile()).then((f) => f.lastModified, () => null);
		},
	};
	return files;
}

export const copyFolder = (machine: string): string => `bunix-${machine.slice(0, 8)}`;
export const COPY = /^bunix-[0-9a-f]{8}$/;

type OpenPicker = (o: object) => Promise<FileSystemFileHandle[]>;

export async function pickSaved(): Promise<FileSystemFileHandle | File | null> {
	const picker = (globalThis as { showOpenFilePicker?: OpenPicker }).showOpenFilePicker;
	if (!picker) return pickFile();
	try {
		return (await picker({ types: [{ description: "Saved Linux", accept: { "application/octet-stream": [".bunix"] } }] }))[0] ?? null;
	} catch (e) {
		if ((e as Error).name === "AbortError") return null;
		throw e;
	}
}

type FolderPicker = (o: object) => Promise<FileSystemDirectoryHandle>;

export async function pickFolder(write = false): Promise<FileSystemDirectoryHandle | null> {
	const picker = (globalThis as { showDirectoryPicker?: FolderPicker }).showDirectoryPicker;
	return await picker?.({ mode: write ? "readwrite" : "read" }).catch((e: Error) => {
		if (e.name === "AbortError") return null;
		throw e;
	}) ?? null;
}
