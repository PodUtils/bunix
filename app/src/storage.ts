// SPDX-License-Identifier: 0BSD
// What the user chose for the storage of a machine: how much space it may
// take, the file that it runs from, the folder for its copy, and the folders
// of the PC that Linux sees. The choices belong to the machine: they are in
// its record (machines.ts). A handle of a file or a folder cannot be in a
// record, so the handles have a small database of their own.

import type { About } from "./envelope.ts";

export interface FolderChoice {
	id: string;
	/** The name in Linux. */
	name: string;
	readOnly: boolean;
}

/** In the record of a machine. A missing key: the user chose nothing. */
export interface StorageChoice {
	/** MiB on the drive of the PC that the machine may take: its changes, its image and its saved memory. */
	driveMiB?: number | null;
	/** GiB that Linux sees as the size of its disk. It only grows. */
	diskGiB?: number | null;
	/** The machine runs from this file, and only its changes are in the browser. `whole`: the file also has the image. */
	base?: { name: string; whole: boolean } | null;
	/** The folder with an up-to-date copy, and the time of the newest one (ms since the epoch). */
	copy?: { id: string; folder: string; saved: number | null } | null;
	folders?: FolderChoice[];
}

/** Which handle: the file of the base, or a folder for the copy or for Linux by the id of its choice. */
export type HandleName = "base" | `copy/${string}` | `folder/${string}`;
export type Handle = FileSystemFileHandle | FileSystemDirectoryHandle;

// --- the orders of the page for the worker of the kernel ----------------------------------

export interface FolderOrder extends FolderChoice {
	/** Null: the page has no permission yet. Linux then says "not connected". */
	dir: FileSystemDirectoryHandle | null;
}

/** `id`: of this choice. A word about another one is old. */
export interface CopyOrder {
	id: string;
	dir: FileSystemDirectoryHandle;
	about: unknown;
	/** The user said yes, one time, to take the place of the copy of this disk. */
	replace?: string;
}

export interface StorageOrder {
	/** Bytes for the files of the disk; null: no limit. */
	limit: number | null;
	/** Bytes of the disk that Linux sees; 0: as it is. */
	diskBytes: number;
	base: FileSystemFileHandle | null;
	copy: CopyOrder | null;
	folders: FolderOrder[];
	/** Where the folders are in Linux, and who owns them (release.ts). Null: the system cannot have them. */
	place: { path: string; uid: number; gid: number } | null;
}

/** What the worker tells the page (disks.ts, Note). */
export type StorageNote = { t: "storage" } & (
	/** The file of the base cannot be read ("changed": another file is there), and Linux waits; or it can be read again. "damaged": a part of it is wrong, and Linux waits for the user. */
	| { what: "base"; state: "lost" | "changed" | "ok" | "damaged"; why?: string }
	/** `to`: CopyOrder.id. `saved`: the time of the state in the folder. `disk`: the folder has the copy of this other disk. */
	| { what: "copy"; to: string; state: "works" | "done" | "failed"; saved: number | null; bytes?: number; ms?: number; error?: { name: string; message: string }; disk?: string }
	| { what: "folder"; id: string; state: "on" | "off" | "lost" | "failed"; error?: { name: string; message: string } }
	/** What Linux wrote to this file of a folder is not on the PC. */
	| { what: "not-saved"; id: string; path: string; name: string }
	/** Linux has no space left because of the limit, or it has some again. */
	/** "refused": this Linux cannot take the number. The disk keeps the limit, and its writes wait there. */
	| { what: "limit"; state: "reached" | "ok" | "refused" });

export interface StorageUse {
	/** Bytes of the files of the disk now, and those that hold data that Linux still needs. */
	used: number;
	live: number;
	/** Bytes that Linux can still write; null: no limit. */
	room: number | null;
	diskBytes: number;
}

/** The calls that the page can make (Machine.ask). */
export interface StorageCalls {
	"storage-use": { arg: undefined; result: StorageUse };
	"storage-limit": { arg: number | null; result: void };
	/** The file of the base has another place now, or a good one is there again. */
	"storage-base": { arg: FileSystemFileHandle; result: void };
	/** Put the complete machine in the place of the file that it runs from. */
	"storage-save-over": { arg: { file: FileSystemFileHandle; about: About; whole: boolean }; result: void };
	/** Go on without the damaged parts of the base. */
	"storage-base-without": { arg: undefined; result: void };
	"storage-copy": { arg: CopyOrder | null; result: void };
	"storage-copy-now": { arg: undefined; result: void };
	"storage-folder": { arg: FolderOrder; result: void };
	"storage-folder-off": { arg: string; result: void };
	/** Before the machine is saved or ends: put all that Linux wrote on the PC. */
	"storage-sync": { arg: undefined; result: string[] };
}

// --- the handles ----------------------------------------------------------------------------

const DB = "bunix-handles", STORE = "handles";

const done = <T>(r: IDBRequest<T>): Promise<T> => new Promise((resolve, reject) => {
	r.onsuccess = () => resolve(r.result);
	r.onerror = () => reject(r.error);
});

async function store<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
	const open = indexedDB.open(DB, 1);
	open.onupgradeneeded = () => open.result.createObjectStore(STORE);
	const db = await done(open);
	try {
		// The answer to a request says nothing yet: the transaction can still end with an error.
		const t = db.transaction(STORE, mode), end = new Promise<void>((resolve, reject) => {
			t.oncomplete = () => resolve();
			t.onabort = () => reject(t.error);
		}), r = fn(t.objectStore(STORE));
		await end;
		return r.result;
	} finally {
		db.close();
	}
}

const key = (machine: string, name: HandleName): string => `${machine}/${name}`;

export const keepHandle = (machine: string, name: HandleName, h: Handle): Promise<unknown> => store("readwrite", (s) => s.put(h, key(machine, name)));
export const dropHandle = (machine: string, name: HandleName): Promise<unknown> => store("readwrite", (s) => s.delete(key(machine, name)));

/** Null: the browser does not have it any more. */
export async function handleOf<T extends Handle>(machine: string, name: HandleName): Promise<T | null> {
	return await store<T | undefined>("readonly", (s) => s.get(key(machine, name))) ?? null;
}

/** Forget all handles of a machine that was removed. */
export async function forgetHandles(machine: string): Promise<void> {
	await store("readwrite", (s) => s.delete(IDBKeyRange.bound(`${machine}/`, `${machine}/\uffff`)));
}

// --- permissions ------------------------------------------------------------------------------

type Mode = { mode: "read" | "readwrite" };
type WithPermission = Handle & { queryPermission?(m: Mode): Promise<PermissionState>; requestPermission?(m: Mode): Promise<PermissionState> };

/** The browser has pickers for files and folders. Brave and other browsers turn them off. */
export const hasPickers = (): boolean => typeof (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker === "function";

export async function allowed(h: Handle, write: boolean): Promise<boolean> {
	return await (h as WithPermission).queryPermission?.({ mode: write ? "readwrite" : "read" }).catch(() => "denied") === "granted";
}

/** Ask the user. Only after a click. Chrome and Edge offer "Allow on every visit" for a handle that the page had before. */
export async function askFor(h: Handle, write: boolean): Promise<boolean> {
	if (await allowed(h, write)) return true;
	return await (h as WithPermission).requestPermission?.({ mode: write ? "readwrite" : "read" }).catch(() => "denied") === "granted";
}
