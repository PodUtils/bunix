// SPDX-License-Identifier: 0BSD
// Files and folders of the user behind the interfaces of disk/: the folder
// of a copy (UserDir), and a saved file that a machine runs from.

import { copiesIn, ForeignFileError, type UserDir } from "../../disk/src/folder-copy.ts";
import { pickFile } from "./ui.ts";

type Dir = FileSystemDirectoryHandle & { entries(): AsyncIterable<[string, FileSystemHandle]> };
const missing = (e: unknown): boolean => (e as Error)?.name === "NotFoundError";
const indexFile = (name: string): boolean => name === "index-a.json" || name === "index-b.json";

/** A folder of the user. Each update gets a new adapter. */
export function userDir(dir: FileSystemDirectoryHandle): UserDir {
	let parts: Promise<Set<string>> | undefined;
	// Record the part names before publication replaces an index.
	const partsBeforeWrite = () => parts ??= copiesIn(files).then((indexes) => {
		const names = new Set<string>();
		for (const x of indexes) {
			names.add(x.ckpt.file);
			for (const s of x.segments) for (const p of s.pieces) names.add(p.file);
		}
		return names;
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
			const names = await partsBeforeWrite(), part = !indexFile(name);
			if (part && await files.size(name) !== null) {
				// A failed write can be followed by a request to remove this name.
				names.delete(name);
				throw new ForeignFileError(`${name} is already in the folder`);
			}
			const file = await dir.getFileHandle(name, { create: true });
			if (part) names.add(name);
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
			if ((await partsBeforeWrite()).has(name)) await dir.removeEntry(name);
		},
		async time(name) {
			// Index times guide retention. A part can change and keep its time.
			if (!indexFile(name)) return null;
			return await dir.getFileHandle(name).then((h) => h.getFile()).then((f) => f.lastModified, () => null);
		},
	};
	return files;
}

/** The folder of one machine in the folder that the user picked. */
export const copyFolder = (machine: string): string => `bunix-${machine.slice(0, 8)}`;
export const COPY = /^bunix-[0-9a-f]{8}$/;

type OpenPicker = (o: object) => Promise<FileSystemFileHandle[]>;

/** Let the user pick a saved Linux. With a handle, Linux can also run from the file. Null: the user stopped. */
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

/** Let the user pick a folder. Null: the user stopped, or the browser has no picker. */
export async function pickFolder(write = false): Promise<FileSystemDirectoryHandle | null> {
	const picker = (globalThis as { showDirectoryPicker?: FolderPicker }).showDirectoryPicker;
	return await picker?.({ mode: write ? "readwrite" : "read" }).catch((e: Error) => {
		if (e.name === "AbortError") return null;
		throw e;
	}) ?? null;
}
