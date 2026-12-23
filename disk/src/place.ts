// SPDX-License-Identifier: 0BSD
// Where the disks are in the storage of the browser.
//
// Chromium notes the directory of a new origin in a database that it does not
// sync. If the power goes off before the system writes it (up to 30 seconds
// on Linux), the next start of the browser finds a directory that belongs to
// nobody and deletes it, with all files that were flushed. A storage bucket
// with a name does not use that database: Chromium makes its record durable
// before open() completes. So the disks are in a bucket of their own. A
// browser without buckets gets a directory in the root of the origin.
//
// In both places, a machine has the directory machines-2/ID, and its disks are
// in disks/NAME there (machines/ belongs to the first public versions of the
// page, whose clean-up would remove what it does not know). Other parts of the site can keep their files of the
// machine beside it: removeMachine() takes all of them. home.ts has the
// directory of one disk.

import { DiskInUseError, NoDiskError, errorName, type Home } from "./backend.ts";
import { CURRENT } from "./format.ts";
import { removeDisks } from "./home.ts";
import { checkName, labelOf, type DiskRef } from "./machine.ts";
import { opfsHome, type OpfsOptions } from "./opfs.ts";

/** The name of the bucket, and of the directory in the root of the origin. */
const BUCKET = "web-disk", MACHINES = "machines-2";

export type Place = "bucket" | "origin";

/** The part of the Storage Buckets API that this file uses; the type library does not have it. */
interface Bucket {
	getDirectory(): Promise<FileSystemDirectoryHandle>;
	/** Only in a page. */
	persist?(): Promise<boolean>;
}
type WithBuckets = Navigator & { storageBuckets?: { open(name: string): Promise<Bucket> } };

/**
 * The bucket. It stays here until this thread ends: Chromium (159 and 161)
 * never settles the promise of getDirectory() if the garbage collector takes
 * the bucket during the call.
 */
let opened: Promise<Bucket | null> | null = null;

/** One call for all callers: a second bucket object would take the place of the first one here. */
const bucket = (): Promise<Bucket | null> => opened ??= (async () => await (navigator as WithBuckets).storageBuckets?.open(BUCKET) ?? null)().catch((e) => {
	opened = null;
	throw e;
});

async function walk(root: FileSystemDirectoryHandle, path: string, create: boolean): Promise<FileSystemDirectoryHandle> {
	let dir = root;
	for (const part of path.split("/")) dir = await dir.getDirectoryHandle(part, { create });
	return dir;
}

/** The directory at a path, or null. Each other error stays an error: a new disk would hide the old one. */
async function find(root: FileSystemDirectoryHandle, path: string, file?: string): Promise<FileSystemDirectoryHandle | null> {
	try {
		const dir = await walk(root, path, false);
		if (file) await dir.getFileHandle(file);
		return dir;
	} catch (e) {
		if (errorName(e) === "NotFoundError") return null;
		throw e;
	}
}

/** The roots that this browser has, the best one first. The one of the origin is made only for `make`. */
async function roots(make = false): Promise<{ root: FileSystemDirectoryHandle; place: Place }[]> {
	const b = await bucket(), all: { root: FileSystemDirectoryHandle; place: Place }[] = [];
	if (b) all.push({ root: await b.getDirectory(), place: "bucket" });
	const origin = await navigator.storage.getDirectory(), root = make && !b ? await walk(origin, BUCKET, true) : await find(origin, BUCKET);
	if (root) all.push({ root, place: "origin" });
	return all;
}

export interface PlaceOptions extends OpfsOptions {
	/** Make the directory if there is no disk. Without it, that is a NoDiskError. */
	create?: boolean;
	/** For tests: only this place. */
	place?: Place;
}

/** The directory of a disk, wherever it is. A new one goes to the best place. */
export async function diskHome(r: DiskRef, o: PlaceOptions = {}): Promise<Home> {
	return opfsHome((await diskDir(r, o)).dir, o);
}

/** The same, as a handle of the browser, and the place that has it. */
export async function diskDir(r: DiskRef, o: PlaceOptions = {}): Promise<{ dir: FileSystemDirectoryHandle; place: Place }> {
	const label = labelOf(r), path = `${MACHINES}/${label.replace("/", "/disks/")}`;
	let all = await roots(o.create);
	if (o.place === "origin" && o.create) all = [{ root: await walk(await navigator.storage.getDirectory(), BUCKET, true), place: "origin" }];
	if (o.place) all = all.filter((x) => x.place === o.place);
	for (const { root, place } of all) {
		const dir = await find(root, path, CURRENT);
		if (dir) return { dir, place };
	}
	if (!o.create) throw new NoDiskError(label, "absent");
	if (!all.length) throw new Error("this browser has no storage buckets");
	return { dir: await walk(all[0]!.root, path, true), place: all[0]!.place };
}

/** The ids of all machines that have files here, complete or not. */
export async function listMachines(): Promise<string[]> {
	const ids = new Set<string>();
	for (const { root } of await roots()) {
		const dir = await find(root, MACHINES);
		if (dir) for await (const [id] of dir as unknown as AsyncIterable<[string]>) ids.add(id);
	}
	return [...ids].sort();
}

/**
 * Remove a machine with all of its files. If one of its disks is open, that
 * is a DiskInUseError, and nothing is removed. No other tab must make a new
 * disk for this machine at the same time: this function does not look again.
 * Then the result is also a DiskInUseError, but the older disks are gone.
 * Only in a worker.
 */
export async function removeMachine(machine: string, waitMs?: number): Promise<void> {
	checkName(machine);
	const found: { home: Home; ref: DiskRef }[] = [], dirs: FileSystemDirectoryHandle[] = [];
	for (const { root } of await roots()) {
		const all = await find(root, MACHINES), disks = all && await find(all, `${machine}/disks`);
		if (all) dirs.push(all);
		if (disks) for await (const [disk] of disks as unknown as AsyncIterable<[string]>) {
			const dir = await find(disks, disk, CURRENT);
			if (dir) found.push({ home: opfsHome(dir, { flushWorker: false }), ref: { machine, disk } });
		}
	}
	// First, no disk is complete. So a removal that stops in the middle leaves nothing that looks like a machine.
	await removeDisks(found, waitMs);
	for (const all of dirs) await all.removeEntry(machine, { recursive: true }).catch((e) => {
		if (errorName(e) === "NoModificationAllowedError") throw new DiskInUseError(`${machine}: a different tab or worker has a file open`, { cause: e });
		if (errorName(e) !== "NotFoundError") throw e;
	});
}

/** Ask the browser to keep the disks when the host has little space. Only a page can call this. */
export async function persistDisks(): Promise<boolean> {
	const origin = await navigator.storage.persist(), b = await bucket();
	return b?.persist ? b.persist() : origin;
}
