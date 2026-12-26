// SPDX-License-Identifier: 0BSD
// Files with synchronous access handles in the origin private file system,
// and the directory interface that the SDK's OpfsDisk uses.
//
// Chromium keeps the names of these files in a database that it does not
// flush. So the code here makes a small set of files once and never deletes
// or renames them while a machine runs.

import { CodedError } from "./codes.ts";
import { opfsFiles } from "../../disk/src/opfs.ts";

/** The part of FileSystemSyncAccessHandle that this project uses. */
export interface SyncFile {
	read(buf: Uint8Array, opts: { at: number }): number;
	write(buf: Uint8Array, opts: { at: number }): number;
	getSize(): number;
	truncate(size: number): void;
	flush(): void;
	close(): void;
}

/** A directory of such files. */
export interface FileDir {
	list(): Promise<string[]>;
	/**
	 * Rejects with an error whose name is DiskInUseError while another worker
	 * has the file. `shared`: several workers can have it at the same time, if
	 * each of them asks for it so.
	 */
	open(name: string, create: boolean, shared?: boolean): Promise<SyncFile>;
	remove(name: string): Promise<void>;
	size(name: string): Promise<number>;
	/** Resolves when the names of all files that are here now survive a power cut. A flush does that for the content only. */
	syncNames?(): Promise<void>;
}

export class DiskInUseError extends Error {
	override name = "DiskInUseError";
}

interface FileHandle {
	getFile(): Promise<File>;
	createSyncAccessHandle(o?: { mode: "readwrite" | "readwrite-unsafe" }): Promise<SyncFile>;
}
interface DirHandle {
	getDirectoryHandle(name: string, o?: { create?: boolean }): Promise<DirHandle>;
	getFileHandle(name: string, o?: { create?: boolean }): Promise<FileHandle>;
	removeEntry(name: string, o?: { recursive?: boolean }): Promise<void>;
	keys(): AsyncIterable<string>;
}

interface Bucket {
	getDirectory(): Promise<unknown>;
}
type Buckets = { storageBuckets?: { open(name: string): Promise<Bucket> } };
/** They stay referenced: Chromium loses a getDirectory() call whose bucket was collected. */
const buckets = new Map<string, Bucket>();

/** The root of the origin's file system, or of a storage bucket of it. A browser without buckets has only the first. */
export async function storageRoot(bucket?: string): Promise<DirHandle> {
	const api = (navigator as Buckets).storageBuckets;
	if (bucket && api && !buckets.has(bucket)) buckets.set(bucket, await api.open(bucket));
	return await (bucket && buckets.get(bucket) || navigator.storage).getDirectory() as DirHandle;
}

/** The directory `path` (parts divided by "/") under storageRoot(); made if it is not there. */
export async function opfsDir(path: string, bucket?: string): Promise<FileDir> {
	let h = await storageRoot(bucket);
	for (const part of path.split("/")) h = await h.getDirectoryHandle(part, { create: true });
	// The handles stay referenced: Chromium can lose a createSyncAccessHandle()
	// call whose file handle was collected.
	const handles = new Map<string, FileHandle>();
	const get = async (name: string, create: boolean) => {
		const known = handles.get(name) ?? await h.getFileHandle(name, { create });
		handles.set(name, known);
		return known;
	};
	return {
		async list() {
			const out: string[] = [];
			for await (const n of h.keys()) out.push(n);
			return out;
		},
		async open(name, create, shared = false) {
			const f = await get(name, create);
			try {
				return await (shared ? f.createSyncAccessHandle({ mode: "readwrite-unsafe" }) : f.createSyncAccessHandle());
			} catch (e) {
				if ((e as Error)?.name === "NotFoundError") handles.delete(name);
				if ((e as Error)?.name === "NoModificationAllowedError") throw new DiskInUseError(`${path}/${name} is open in another worker`, { cause: e });
				throw e;
			}
		},
		async remove(name) {
			handles.delete(name);
			await h.removeEntry(name).catch((e: Error) => {
				if (e?.name !== "NotFoundError") throw e;
			});
		},
		async size(name) {
			return (await (await get(name, false)).getFile()).size;
		},
		// disk/ has the way to do this, and the reasons.
		syncNames: () => opfsFiles(h as unknown as FileSystemDirectoryHandle, { flushWorker: false }).syncNames!(),
	};
}

/**
 * Open `name`, and wait while another worker still has it: a worker that
 * ended gives its files back some time later.
 */
export async function openWait(dir: FileDir, name: string, waitMs = 5000, shared = false): Promise<SyncFile> {
	for (const end = performance.now() + waitMs; ;) {
		try {
			return await dir.open(name, true, shared);
		} catch (e) {
			if ((e as Error)?.name !== "DiskInUseError" || performance.now() > end) throw e;
			await new Promise((r) => setTimeout(r, 20));
		}
	}
}

/** Read exactly `buf.length` bytes, or return false (a short file). */
export function readFull(f: SyncFile, buf: Uint8Array, at: number): boolean {
	for (let n = 0; n < buf.length;) {
		const k = f.read(n ? buf.subarray(n) : buf, { at: at + n });
		if (k <= 0) return false;
		n += k;
	}
	return true;
}

/** Write all of `buf`, or throw. */
export function writeFull(f: SyncFile, buf: Uint8Array, at: number): void {
	for (let n = 0; n < buf.length;) {
		const k = f.write(n ? buf.subarray(n) : buf, { at: at + n });
		if (k <= 0) throw new Error(`short write at ${at + n}`);
		n += k;
	}
}

/** A size query can fail while the saved bytes are still intact. */
export function snapshotSize(f: SyncFile): number {
	try {
		return f.getSize();
	} catch (cause) {
		throw new CodedError("disk-failed", "cannot read the size of the saved memory", { cause });
	}
}

/** A read that stops inside the file says nothing about the validity of the save. */
export function readSnapshot(f: SyncFile, buf: Uint8Array, at: number): boolean {
	try {
		if (readFull(f, buf, at)) return true;
	} catch (cause) {
		throw new CodedError("disk-failed", "cannot read the saved memory", { cause });
	}
	if (at + buf.length > snapshotSize(f)) return false;
	throw new CodedError("disk-failed", "the read stopped inside the saved memory file");
}
