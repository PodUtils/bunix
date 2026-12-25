// SPDX-License-Identifier: 0BSD
// Storage choices belong to the machine record. The browser keeps native
// handles separately in IndexedDB.

import type { About } from "./envelope.ts";

export interface FolderChoice {
	id: string;
	name: string;
	readOnly: boolean;
}

export interface StorageChoice {
	/** MiB for the changes, system image and saved memory together. */
	driveMiB?: number | null;
	/** GiB that Linux sees. The disk only grows. */
	diskGiB?: number | null;
	base?: { name: string; whole: boolean } | null;
	copy?: { id: string; folder: string; saved: number | null } | null;
	folders?: FolderChoice[];
}

export type HandleName = "base" | `copy/${string}` | `folder/${string}`;
export type Handle = FileSystemFileHandle | FileSystemDirectoryHandle;

export interface FolderOrder extends FolderChoice {
	/** Null while permission is missing. */
	dir: FileSystemDirectoryHandle | null;
}

/** The exact destination shown in the replacement question. It travels with that answer. */
export interface CopyApproval {
	choice: string;
	source: string;
	disk: string;
	dir: FileSystemDirectoryHandle;
	generations: string[];
}

export interface CopyOrder {
	id: string;
	dir: FileSystemDirectoryHandle;
	about: unknown;
	/** One approval for the disk currently in this folder. */
	approval?: CopyApproval;
}

export interface StorageOrder {
	limit: number | null;
	diskBytes: number;
	base: FileSystemFileHandle | null;
	copy: CopyOrder | null;
	folders: FolderOrder[];
	place: { path: string; uid: number; gid: number } | null;
}

export type StorageNote = { t: "storage" } & (
	/** Degraded reads return an error until a good base is attached. */
	| { what: "base"; state: "lost" | "changed" | "ok" | "damaged" | "degraded"; why?: string }
	| { what: "copy"; to: string; state: "works" | "done" | "failed"; saved: number | null; bytes?: number; ms?: number; error?: { name: string; message: string }; disk?: string; approval?: CopyApproval }
	| { what: "folder"; id: string; state: "on" | "off" | "lost" | "failed"; error?: { name: string; message: string } }
	| { what: "not-saved"; id: string; path: string; name: string }
	| { what: "limit"; state: "reached" | "full" | "ok" | "refused" });

export interface StorageUse {
	used: number;
	live: number;
	room: number | null;
	diskBytes: number;
}

export interface StorageCalls {
	"storage-use": { arg: undefined; result: StorageUse };
	"storage-limit": { arg: number | null; result: void };
	"storage-base": { arg: FileSystemFileHandle; result: void };
	"storage-save-over": { arg: { file: FileSystemFileHandle; about: About; whole: boolean }; result: void };
	"storage-base-without": { arg: undefined; result: void };
	"storage-copy": { arg: CopyOrder | null; result: void };
	"storage-copy-now": { arg: undefined; result: void };
	"storage-folder": { arg: FolderOrder; result: void };
	"storage-folder-off": { arg: string; result: void };
	"storage-sync": { arg: undefined; result: string[] };
}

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
		// A successful request can still have its transaction aborted.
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

export async function handleOf<T extends Handle>(machine: string, name: HandleName): Promise<T | null> {
	return await store<T | undefined>("readonly", (s) => s.get(key(machine, name))) ?? null;
}

export async function forgetHandles(machine: string): Promise<void> {
	await store("readwrite", (s) => s.delete(IDBKeyRange.bound(`${machine}/`, `${machine}/\uffff`)));
}

type Mode = { mode: "read" | "readwrite" };
type WithPermission = Handle & { queryPermission?(m: Mode): Promise<PermissionState>; requestPermission?(m: Mode): Promise<PermissionState> };

export const hasPickers = (): boolean => typeof (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker === "function";

export async function allowed(h: Handle, write: boolean): Promise<boolean> {
	return await (h as WithPermission).queryPermission?.({ mode: write ? "readwrite" : "read" }).catch(() => "denied") === "granted";
}

export async function askFor(h: Handle, write: boolean): Promise<boolean> {
	if (await allowed(h, write)) return true;
	return await (h as WithPermission).requestPermission?.({ mode: write ? "readwrite" : "read" }).catch(() => "denied") === "granted";
}
