// SPDX-License-Identifier: 0BSD
// The Backend of the browser: a directory of the origin private file system.
// Synchronous access handles exist only in a dedicated worker.

import { DiskInUseError, errorName, type Backend, type SyncFile } from "./backend.ts";
import { Flusher } from "./flusher.ts";
import { SUPER } from "./format.ts";

/**
 * The file handles in use. Chromium 159 never settles the promise of
 * createSyncAccessHandle() if the garbage collector takes the
 * FileSystemFileHandle first, and nothing else in this module refers to it
 * during the wait. A file stays here until its access handle is closed.
 */
const inUse = new Set<OpfsFile>();

/** How many files are open or on their way (for the tests). */
export const openFiles = (): number => inUse.size;

/** The type library has this only for a worker (FileSystemSyncAccessHandle). */
type WithAccess = FileSystemFileHandle & { createSyncAccessHandle(o?: { mode: string }): Promise<SyncFile> };

let keys = 0;

class OpfsFile implements SyncFile {
	readonly file: FileSystemFileHandle;
	readonly key = ++keys;
	#h: SyncFile | null = null;
	#flusher: Flusher | null;
	/** The flusher has a handle of this file. */
	#there = false;
	flushLater?: () => Promise<void>;

	constructor(file: FileSystemFileHandle, flusher: Flusher | null) {
		this.file = file;
		this.#flusher = flusher;
		if (flusher?.works) this.flushLater = () => {
			if (!flusher.works) return new Promise((done) => { done(this.flush()); });
			this.#there = true;
			return flusher.flush(this.key, this.file, () => this.#h!.flush());
		};
		inUse.add(this);
	}

	async start(): Promise<this> {
		try {
			// Other browsers ignore the mode, and the handle is exclusive.
			this.#h = await (this.file as WithAccess).createSyncAccessHandle(this.#flusher ? { mode: "readwrite-unsafe" } : undefined);
			return this;
		} catch (e) {
			inUse.delete(this);
			throw e;
		}
	}

	read(buf: Uint8Array, opts: { at: number }): number {
		return this.#h!.read(buf, opts);
	}

	write(buf: Uint8Array, opts: { at: number }): number {
		return this.#h!.write(buf, opts);
	}

	truncate(size: number): void {
		this.#h!.truncate(size);
	}

	getSize(): number {
		return this.#h!.getSize();
	}

	flush(): void {
		this.#h!.flush();
	}

	close(): void {
		this.#h?.close();
		if (this.#there) this.#flusher!.forget(this.key);
		inUse.delete(this);
	}
}

// --- names -----------------------------------------------------------------
//
// Chromium keeps the names of OPFS files in a LevelDB database, and it writes
// that database without a sync: a name that is some minutes old can be gone
// after a power cut, and the content of the file with it. No call of the web
// platform makes a name durable. But LevelDB moves its log to a table when
// the log has more than 4 MiB, and it does sync the table. Long names of
// directories, made and removed again, fill the log.

/** LevelDB's default size of its write buffer, and a part for the overhead that is not counted here. */
const CHURN_BYTES = 4 * 1048576 * 1.25;
const CHURN_NAME = 12000;
const CHURN = "churn-";

async function churn(dir: FileSystemDirectoryHandle): Promise<void> {
	const tail = "x".repeat(CHURN_NAME), id = Math.random().toString(36).slice(2);
	// A record has the name in UTF-8. The database has it in the entry of the file and in the key of its parent.
	const count = Math.ceil(CHURN_BYTES / (2 * CHURN_NAME));
	let next = 0;
	await Promise.all(Array.from({ length: 8 }, async () => {
		while (next < count) {
			const name = `${CHURN}${id}-${next++}-${tail}`;
			await dir.getDirectoryHandle(name, { create: true });
			await dir.removeEntry(name);
		}
	}));
}

export interface OpfsOptions {
	/** False: do not make names durable (for a test that shows the fault). */
	syncNames?: boolean;
	/** Makes the worker of flush-worker.ts. Without it, a flush stops this thread until it is complete. */
	flushWorker?: () => Worker;
}

/** For OpfsOptions, when the sources are served as modules. A bundler needs its own form of this. */
export const flushWorker = (): Worker => new Worker(new URL("./flush-worker.ts", import.meta.url), { type: "module" });

/** A Backend on a directory of the origin private file system. */
export function opfsFiles(dir: FileSystemDirectoryHandle, o: OpfsOptions = {}): Backend {
	const flusher = o.flushWorker ? new Flusher(o.flushWorker()) : null;
	return {
		async list() {
			const names: string[] = [];
			for await (const [name, h] of dir as unknown as AsyncIterable<[string, FileSystemHandle]>) {
				if (h.kind === "file") names.push(name);
				// A session that ended in churn() left it.
				else if (name.startsWith(CHURN)) await dir.removeEntry(name).catch(() => {});
			}
			return names;
		},
		async open(name, create) {
			const file = await dir.getFileHandle(name, { create });
			try {
				// The superblock is the lock of the disk: its handle is always exclusive.
				return await new OpfsFile(file, name === SUPER ? null : flusher).start();
			} catch (e) {
				if (errorName(e) === "NoModificationAllowedError") throw new DiskInUseError(`${name}: a different tab or worker has it open`, { cause: e });
				throw e;
			}
		},
		async size(name) {
			return (await (await dir.getFileHandle(name)).getFile()).size;
		},
		async remove(name) {
			await dir.removeEntry(name).catch((e) => {
				if (errorName(e) !== "NotFoundError") throw e;
			});
		},
		async syncNames() {
			if (o.syncNames !== false) await churn(dir);
		},
		end() {
			flusher?.end();
		},
	};
}

/** The directory of one disk: `path` from the root of the origin private file system. It is made if it is missing. */
export async function opfsPath(path: string): Promise<FileSystemDirectoryHandle> {
	let dir = await navigator.storage.getDirectory();
	for (const part of path.split("/")) dir = await dir.getDirectoryHandle(part, { create: true });
	return dir;
}
