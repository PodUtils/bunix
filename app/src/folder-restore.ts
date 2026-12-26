// SPDX-License-Identifier: 0BSD
// Read a folder checkpoint into a new disk. Only the browser disk is writable.

import { copiesIn, stageCopy, type UserDir } from "../../disk/src/folder-copy.ts";
import { switchDisk } from "../../disk/src/home.ts";
import { diskHome } from "../../disk/src/place.ts";
import { CodedError, codeOf } from "../../mem/src/codes.ts";
import { readAbout, type About } from "./envelope.ts";
import { describe, type Described } from "./image-hash.ts";
import { baseOf, diskRef, sameBase } from "./machines.ts";

export interface Generation {
	index: File;
	seq: number;
	bytes: number;
	saved: number;
	about: About;
}

export interface FolderCopy {
	dir: FileSystemDirectoryHandle;
	states: Generation[];
	uncertain: boolean;
}

type Dir = FileSystemDirectoryHandle & { values(): AsyncIterable<FileSystemHandle> };

/** Present one selected index to the disk reader. Keep its snapshot through confirmation. */
function reader(dir: FileSystemDirectoryHandle, index: File): UserDir {
	const file = async (name: string) => name === "index-a.json" ? index : (await dir.getFileHandle(name)).getFile();
	const denied = async (): Promise<never> => { throw new Error("The copy is read-only."); };
	return {
		size: async name => name === "index-b.json" ? null : (await file(name)).size,
		read: async (name, at, bytes) => new Uint8Array(await (await file(name)).slice(at, at + bytes).arrayBuffer()),
		list: async () => [], write: denied, remove: denied,
	};
}

export async function findCopies(root: FileSystemDirectoryHandle): Promise<FolderCopy[]> {
	const dirs = [root], out: FolderCopy[] = [];
	for await (const entry of (root as Dir).values()) {
		if (entry.kind === "directory" && /^bunix-[0-9a-f]{8}$/.test(entry.name)) dirs.push(entry as FileSystemDirectoryHandle);
	}
	let damaged = false;
	for (const dir of dirs) {
		const groups = new Map<string, Generation[]>();
		let uncertain = false;
		for (const name of ["index-a.json", "index-b.json", "index-c.json"]) {
			try {
				const file = await (await dir.getFileHandle(name)).getFile();
				const [index] = await copiesIn(reader(dir, file));
				if (!index) throw new CodedError("disk-damaged", "the checkpoint index is incomplete");
				const about = readAbout(index.about);
				const states = groups.get(about.machine.id) ?? [];
				const bytes = index.ckpt.bytes + index.segments.reduce((sum, segment) => sum + segment.pieces.at(-1)!.to, 0);
				states.push({ index: file, seq: index.seq, saved: index.saved, bytes, about });
				groups.set(about.machine.id, states);
			} catch (e) {
				if ((e as Error).name === "NotFoundError") continue;
				if (["UnsupportedDiskError", "NotAllowedError"].includes((e as Error).name)) throw e;
				damaged = uncertain = true;
			}
		}
		for (const states of groups.values()) out.push({ dir, states: states.sort((a, b) => b.seq - a.seq), uncertain });
	}
	if (!out.length && damaged) throw new CodedError("disk-damaged", "the folder has no readable checkpoint");
	return out.sort((a, b) => b.states[0]!.saved - a.states[0]!.saved);
}

async function findImage(dir: FileSystemDirectoryHandle, digest: string, progress: (n: number, total: number) => void) {
	const prefix = `system-1-${digest}-`;
	for await (const entry of (dir as Dir).values()) {
		if (entry.kind !== "file" || !entry.name.startsWith(prefix) || !/^[0-9a-f-]{36}\.erofs$/.test(entry.name.slice(prefix.length))) continue;
		const file = await (entry as FileSystemFileHandle).getFile(), image = await describe(file, n => progress(n, file.size));
		if (image.digest === digest) return { file, image };
	}
	throw new CodedError("content-missing", "the folder lacks a verified system image or layer");
}

export async function unfold(to: string, copy: FolderCopy, keep: (file: File, image: Described, layer: boolean) => Promise<void>, progress: (n: number, total: number) => void) {
	const ref = diskRef(to), home = await diskHome(ref, { create: true });
	let firstError: unknown;
	for (const [i, state] of copy.states.entries()) {
		let staged: Awaited<ReturnType<typeof stageCopy>> | undefined;
		try {
			staged = await stageCopy(home, ref, reader(copy.dir, state.index), progress);
			const { index } = staged, about = readAbout(index.about), base = baseOf(index.disk.identity);
			if (!base || !sameBase(base, { image: about.image, layers: about.layers ?? [] })) throw new CodedError("disk-other", "the checkpoint names another system image");
			const images: Described[] = [];
			for (const digest of [about.image, ...about.layers ?? []]) {
				const { file, image } = await findImage(copy.dir, digest, progress);
				await keep(file, image, images.length > 0);
				images.push(image);
			}
			await switchDisk(home, ref, staged.dir);
			return { about, saved: index.saved, older: i > 0 || copy.uncertain, images };
		} catch (e) {
			if (staged) await home.removeDir(staged.dir).catch(() => {});
			if (["disk-full", "disk-in-use", "disk-unsupported"].includes(codeOf(e)) || ["UnsupportedDiskError", "QuotaExceededError", "NotAllowedError"].includes((e as Error).name)) throw e;
			firstError ??= e;
		}
	}
	throw firstError ?? new CodedError("disk-damaged", "no complete checkpoint");
}
