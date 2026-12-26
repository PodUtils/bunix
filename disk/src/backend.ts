// SPDX-License-Identifier: 0BSD
// The store under the disk: one directory of files with synchronous I/O.
// The disk uses nothing else of its host, so a new host needs only these two
// interfaces. opfs.ts is the browser (OPFS), node-files.ts is a directory of
// plain files, and test/model.ts is a model that cuts the power.

/** One open file. FileSystemSyncAccessHandle has this shape. */
export interface SyncFile {
	/** Read into buf from byte `at`. The result is the byte count; it is less than buf.length at the end of the file. */
	read(buf: Uint8Array, opts: { at: number }): number;
	/** Write buf at byte `at`. A full disk or quota throws an error with the name QuotaExceededError. */
	write(buf: Uint8Array, opts: { at: number }): number;
	truncate(size: number): void;
	getSize(): number;
	/** When this returns, the content and the length of the file survive a power cut. */
	flush(): void;
	/**
	 * Optional: a flush() that can run on a different thread. When the promise
	 * resolves, all writes before this call are durable. Null: they are
	 * durable now.
	 */
	flushLater?(): Promise<void> | null;
	/** Optional, for a file with flushLater(): call this before a change of its length, and wait. */
	settle?(): Promise<void> | null;
	close(): void;
}

export interface Backend {
	/** Can the limit set by the user hold this many more bytes? */
	fitsLimit?(bytes: number): boolean;
	/** The names of all files. */
	list(): Promise<string[]>;
	/**
	 * Open a file, or make it with `create`. An error with the name
	 * NotFoundError means that the file is missing. DiskInUseError means that
	 * a different handle has it open: a file has one handle at a time.
	 */
	open(name: string, create: boolean): Promise<SyncFile>;
	/** The length of a file that is not open. */
	size(name: string): Promise<number>;
	remove(name: string): Promise<void>;
	/** When this resolves, each file made before the call keeps its name after a power cut. */
	syncNames(): Promise<void>;
	/** The disk is closed. */
	end?(): void;
}

/** The directory of one disk. Each format and each import has a directory of its own in it (home.ts). */
export interface Home {
	/** The files directly in it. */
	top: Backend;
	/** The names of the directories in it. */
	dirs(): Promise<string[]>;
	/** The files of a directory. */
	dir(name: string, create: boolean): Promise<Backend>;
	/** Remove a directory with all files in it. A DiskInUseError if one of them is open; then all of them stay. */
	removeDir(name: string): Promise<void>;
}

/** A different tab, worker or process has the disk open. */
export class DiskInUseError extends Error {
	override name = "DiskInUseError";
}

/** The content of the disk is damaged, or it is not a disk. */
export class CorruptDiskError extends Error {
	override name = "CorruptDiskError";
}

/**
 * There is no disk to open. `absent`: nothing was ever made here. `partial`:
 * a format, an import or a removal did not end. Only then a new disk can
 * take the place.
 */
export class NoDiskError extends Error {
	override name = "NoDiskError";
	readonly state: "absent" | "partial";

	constructor(disk: string, state: "absent" | "partial") {
		super(`${disk}: ${state === "absent" ? "there is no disk" : "the disk was not made completely"}`);
		this.state = state;
	}
}

/** There is a complete disk where a new one must go. */
export class DiskExistsError extends Error {
	override name = "DiskExistsError";
}

/** The files have the disk of a different machine: somebody copied or moved them by hand. An export and an import make a correct copy. */
export class WrongMachineError extends Error {
	override name = "WrongMachineError";
}

/** A newer program made this disk or this image. Nothing was written to it. */
export class UnsupportedDiskError extends Error {
	override name = "UnsupportedDiskError";
	readonly version: number;
	readonly features: number;

	constructor(what: string, version: number, features: number) {
		super(`${what} needs a newer program (version ${version}, features ${features.toString(16)})`);
		this.version = version;
		this.features = features;
	}
}

export const errorName = (e: unknown): string => (e as Error)?.name ?? "";

/** The host has no space for a write. */
export const isFull = (e: unknown): boolean => errorName(e) === "QuotaExceededError";

const full = (): never => { throw Object.assign(new Error("the host does not take this file"), { name: "QuotaExceededError" }); };
/** In the place of a file that a full host did not take. It is empty, and each write says that the host is full. */
export const NO_FILE: SyncFile = { read: () => 0, write: full, truncate: (n) => { if (n) full(); }, getSize: () => 0, flush() {}, close() {} };

/** Open a file whose handle is the lock of a disk. If a different owner has it, wait. */
export async function lock(be: Backend, file: string, disk: string, create: boolean, waitMs = 5000): Promise<SyncFile> {
	const until = Date.now() + waitMs;
	for (;;) {
		try {
			return await be.open(file, create);
		} catch (e) {
			if (errorName(e) === "NotFoundError") throw new NoDiskError(disk, "absent");
			if (errorName(e) !== "DiskInUseError") throw e;
			if (Date.now() >= until) throw new DiskInUseError(`${disk} is open in a different tab or worker`);
			await new Promise((r) => setTimeout(r, 50));
		}
	}
}

/** Read until buf is full or the file ends; the result is the byte count. */
export function readFully(f: SyncFile, buf: Uint8Array, at: number): number {
	let n = 0;
	while (n < buf.length) {
		const k = f.read(n ? buf.subarray(n) : buf, { at: at + n });
		if (k <= 0) break;
		n += k;
	}
	return n;
}

/** Write all of buf. A short write means that the host has no space. */
export function writeFully(f: SyncFile, buf: Uint8Array, at: number): void {
	let n = 0;
	while (n < buf.length) {
		const k = f.write(n ? buf.subarray(n) : buf, { at: at + n });
		if (k <= 0) throw Object.assign(new Error("short write"), { name: "QuotaExceededError" });
		n += k;
	}
}
