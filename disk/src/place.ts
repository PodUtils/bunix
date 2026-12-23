// SPDX-License-Identifier: 0BSD
// Where the disks are in the storage of the browser.
//
// Chromium notes the directory of a new origin in a database that it does not
// sync. If the power goes off before the system writes it (up to 30 seconds
// on Linux), the next start of the browser finds a directory that belongs to
// nobody and deletes it, with all files that were flushed. A storage bucket
// with a name does not use that database: Chromium makes its record durable
// before open() completes. So the disks are in a bucket of their own. A
// browser without buckets gets the root of the origin.

import { errorName } from "./backend.ts";
import { SUPER } from "./format.ts";

const BUCKET = "web-disk";

export type Place = "bucket" | "origin";

/** The part of the Storage Buckets API that this file uses; the type library does not have it. */
interface Bucket {
	getDirectory(): Promise<FileSystemDirectoryHandle>;
	/** Only in a page. */
	persist?(): Promise<boolean>;
}
type WithBuckets = Navigator & { storageBuckets?: { open(name: string): Promise<Bucket> } };

const bucket = async (): Promise<Bucket | null> => await (navigator as WithBuckets).storageBuckets?.open(BUCKET) ?? null;

async function walk(root: FileSystemDirectoryHandle, path: string, create: boolean): Promise<FileSystemDirectoryHandle> {
	let dir = root;
	for (const part of path.split("/")) dir = await dir.getDirectoryHandle(part, { create });
	return dir;
}

/** The directory of a disk that is there, or null. An error is not "no disk": a new disk would hide the old one. */
async function find(root: FileSystemDirectoryHandle, path: string): Promise<FileSystemDirectoryHandle | null> {
	try {
		const dir = await walk(root, path, false);
		await dir.getFileHandle(SUPER);
		return dir;
	} catch (e) {
		if (errorName(e) === "NotFoundError") return null;
		throw e;
	}
}

/** A directory in the root of the origin. It is made if it is missing. */
export async function opfsPath(path: string): Promise<FileSystemDirectoryHandle> {
	return walk(await navigator.storage.getDirectory(), path, true);
}

/**
 * The directory of a disk: the one that has the disk, or a new one in the
 * best place. `place` is for tests: only this place.
 */
export async function diskPath(path: string, place?: Place): Promise<{ dir: FileSystemDirectoryHandle; place: Place }> {
	const b = place === "origin" ? null : await (await bucket())?.getDirectory() ?? null;
	if (place === "bucket" && !b) throw new Error("this browser has no storage buckets");
	const inBucket = b && await find(b, path);
	if (inBucket) return { dir: inBucket, place: "bucket" };
	const inOrigin = place !== "bucket" && await find(await navigator.storage.getDirectory(), path);
	if (inOrigin) return { dir: inOrigin, place: "origin" };
	return b ? { dir: await walk(b, path, true), place: "bucket" } : { dir: await opfsPath(path), place: "origin" };
}

/** Where the disk of `path` is now, or null. It makes nothing, and a page can call it. */
export async function findDisk(path: string): Promise<Place | null> {
	const b = await (await bucket())?.getDirectory();
	if (b && await find(b, path)) return "bucket";
	return await find(await navigator.storage.getDirectory(), path) ? "origin" : null;
}

/** Ask the browser to keep the disks when the host has little space. Only a page can call this. */
export async function persistDisks(): Promise<boolean> {
	const origin = await navigator.storage.persist(), b = await bucket();
	return b?.persist ? b.persist() : origin;
}
