// SPDX-License-Identifier: 0BSD
// Native file handles for folder copies and file-backed machines.

import { copiesIn, ForeignFileError, type CopyIndex, type UserDir } from "../../disk/src/folder-copy.ts";
import { Sha256 } from "./sha256.ts";
import { stillOwned, type PartOwner } from "./share/part-owner.ts";
import { pickFile } from "./ui.ts";

type Dir = FileSystemDirectoryHandle & { entries(): AsyncIterable<[string, FileSystemHandle]> };
const missing = (e: unknown): boolean => (e as Error)?.name === "NotFoundError";
export const indexSlots = ["index-a.json", "index-b.json", "index-c.json"] as const;
export const indexFile = (name: string): boolean => indexSlots.some((slot) => slot === name);

/** Select one index and keep all of its checkpoint and segment files visible. */
export function oneSlot(files: UserDir, name: string): UserDir {
	return { ...files, size: (n) => indexFile(n) && n !== name ? Promise.resolve(null) : files.size(n) };
}

export async function copySlots(files: UserDir): Promise<Map<string, CopyIndex>> {
	const found = new Map<string, CopyIndex>();
	for (const name of indexSlots) {
		if (await files.size(name) === null) continue;
		const [index] = await copiesIn(oneSlot(files, name));
		if (!index) throw new ForeignFileError(`${name} is occupied and cannot be identified`);
		found.set(name, index);
	}
	return found;
}

export function userDir(dir: FileSystemDirectoryHandle): UserDir {
	let ownership: Promise<{ indexes: Map<string, CopyIndex>; parts: Map<string, PartOwner | null> }> | undefined;
	const beforeWrite = () => ownership ??= copySlots(files).then((indexes) => {
		const parts = new Map<string, PartOwner | null>();
		const add = (file: string, bytes: number, hash: string) => {
			const old = parts.get(file);
			if (old === undefined) parts.set(file, { bytes, hash, blocks: true });
			else if (!old || old.bytes !== bytes || old.hash !== hash) parts.set(file, null);
		};
		for (const x of indexes.values()) {
			add(x.ckpt.file, x.ckpt.bytes, x.ckpt.hash);
			for (const s of x.segments) for (const p of s.pieces) add(p.file, p.to - p.from, p.hash);
		}
		return { indexes, parts };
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
				owned.parts.delete(name);
				throw new ForeignFileError(`${name} is already in the folder`);
			}
			const file = await dir.getFileHandle(name, { create: true });
			const hash = part ? new Sha256() : null;
			let bytes = 0;
			if (part) {
				if ((await file.getFile()).size !== 0) throw new ForeignFileError(`${name} is already in the folder`);
				owned.parts.set(name, { bytes: 0, hash: new Sha256().hex(), blocks: false });
			}
			const w = await file.createWritable({ mode: "exclusive" } as FileSystemCreateWritableOptions);
			try {
				for await (const p of pieces) {
					hash?.update(p);
					bytes += p.length;
					await w.write(p as Uint8Array<ArrayBuffer>);
				}
				await w.close();
				if (hash) owned.parts.set(name, { bytes, hash: hash.hex(), blocks: false });
			} catch (e) {
				await w.abort().catch(() => {});
				throw e;
			}
		},
		async remove(name) {
			const owned = await beforeWrite(), original = owned.indexes.get(name);
			if (original) {
				const current = (await copySlots(files)).get(name);
				if (current && JSON.stringify(current) === JSON.stringify(original)) await dir.removeEntry(name);
				return;
			}
			const part = owned.parts.get(name);
			if (!part) return;
			const h = await dir.getFileHandle(name), file = await h.getFile();
			if (!await stillOwned(file, part)) return;
			const now = await h.getFile();
			if (now.size === file.size && now.lastModified === file.lastModified) await dir.removeEntry(name);
		},
		async time(name) {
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
