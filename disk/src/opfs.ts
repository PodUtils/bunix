// SPDX-License-Identifier: 0BSD
// The Backend of the browser: a directory of the origin private file system.
// Synchronous access handles exist only in a dedicated worker.

import { DiskInUseError, errorName, type Backend, type Home, type SyncFile } from "./backend.ts";
import { flushWorker } from "./flush-worker.ts";
import { Flusher } from "./flusher.ts";
import { CURRENT, SUPER } from "./format.ts";

/**
 * The file handles in use. Chromium (159 and 161) never settles the promise of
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

/** Files that this thread closed, and that the flusher closes now. */
type Closing = Map<string, Promise<void>>;

class OpfsFile implements SyncFile {
	readonly file: FileSystemFileHandle;
	#closing: Closing;
	readonly key = ++keys;
	#h: SyncFile | null = null;
	#flusher: Flusher | null;
	/** The flusher has a handle of this file, or it closes that now. */
	#there = false;
	#leaving: Promise<void> | null = null;
	/** The length at the newest flush. */
	#size = -1;
	flushLater?: () => Promise<void> | null;

	constructor(file: FileSystemFileHandle, flusher: Flusher | null, closing: Closing) {
		this.file = file;
		this.#closing = closing;
		this.#flusher = flusher;
		if (flusher?.works) this.flushLater = () => this.#later(flusher);
		inUse.add(this);
	}

	/**
	 * Chromium adds the growth of a file to the quota once for each handle
	 * that is open during the growth. So the worker has a handle only while
	 * the length of the file does not change.
	 */
	#later(flusher: Flusher): Promise<void> | null {
		const h = this.#h!, size = h.getSize(), same = size === this.#size;
		this.#size = size;
		if (same && flusher.works && flusher.slow) {
			this.#there = true;
			return flusher.flush(this.key, this.file, () => this.#h!.flush());
		}
		if (!same) void this.settle();
		flusher.now(() => h.flush());
		return null;
	}

	settle(): Promise<void> | null {
		if (!this.#there) return this.#leaving;
		this.#there = false;
		return this.#leaving = this.#flusher!.forget(this.key).catch(() => {});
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
		inUse.delete(this);
		const { name } = this.file, all = this.#closing, end = this.settle()?.then(() => { if (all.get(name) === end) all.delete(name); });
		if (end) all.set(name, end);
	}
}

// --- names -----------------------------------------------------------------
//
// Chromium keeps the names of OPFS files in a LevelDB database, and it writes
// that database without a sync: a name that is some minutes old can be gone
// after a power cut, and the content of the file with it. No call of the web
// platform makes a name durable. But when LevelDB has 4 MiB of new records, it
// writes them to a table on a different thread, and it does sync the table.
// Long names of directories, made and removed again, fill this buffer. The
// second full buffer must wait until the table of the first one is durable,
// so after two of them the names are safe.

/** Two times LevelDB's default size of its write buffer, and a part for the overhead that is not counted here. */
const CHURN_BYTES = 2 * 4 * 1048576 * 1.1;
const CHURN_NAME = 12000;
const CHURN = "churn-";

async function churn(dir: FileSystemDirectoryHandle): Promise<void> {
	const tail = "x".repeat(CHURN_NAME), id = Math.random().toString(36).slice(2);
	// A record has the name in UTF-8. The database has it in the entry of the file and in the key of its parent.
	const count = Math.ceil(CHURN_BYTES / (2 * CHURN_NAME));
	let next = 0;
	// A session that ended here left some of them.
	for await (const [name] of dir as unknown as AsyncIterable<[string]>) if (name.startsWith(CHURN)) await dir.removeEntry(name).catch(() => {});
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
	/** False: a flush stops this thread until it is complete. Otherwise a slow medium gets a worker for it (flush-worker.ts); "always": each medium. */
	flushWorker?: boolean | "always";
}

/** A Backend on a directory of the origin private file system. */
export function opfsFiles(dir: FileSystemDirectoryHandle, o: OpfsOptions = {}): Backend {
	const flusher = o.flushWorker !== false ? new Flusher(flushWorker(), o.flushWorker === "always") : null, closing: Closing = new Map();
	return {
		async list() {
			const names: string[] = [];
			for await (const [name, h] of dir as unknown as AsyncIterable<[string, FileSystemHandle]>) if (h.kind === "file") names.push(name);
			return names;
		},
		async open(name, create) {
			const file = await dir.getFileHandle(name, { create });
			// The length of the file can change after this, and then no handle of the flusher can be there.
			await closing.get(name);
			try {
				// The handle of these files is the lock of the disk: it is always exclusive.
				return await new OpfsFile(file, name === SUPER || name === CURRENT ? null : flusher, closing).start();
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

/** The directory of a disk (home.ts). */
export function opfsHome(dir: FileSystemDirectoryHandle, o: OpfsOptions = {}): Home {
	return {
		top: opfsFiles(dir, { ...o, flushWorker: false }),
		async dirs() {
			const names: string[] = [];
			for await (const [name, h] of dir as unknown as AsyncIterable<[string, FileSystemHandle]>) if (h.kind === "directory") names.push(name);
			return names;
		},
		async dir(name, create) {
			return opfsFiles(await dir.getDirectoryHandle(name, { create }), o);
		},
		async removeDir(name) {
			await dir.removeEntry(name, { recursive: true }).catch((e) => {
				if (errorName(e) === "NoModificationAllowedError") throw new DiskInUseError(`${name}: a different tab or worker has it open`, { cause: e });
				if (errorName(e) !== "NotFoundError") throw e;
			});
		},
	};
}
