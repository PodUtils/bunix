// SPDX-License-Identifier: 0BSD
// The directory of a disk: open the disk, make it, replace it, remove it.
//
// Each format and each import has a new directory. The file `current` says
// which directory is the disk (slots.ts has its format), and its handle is
// the lock of the disk. So a new disk is complete and durable before one
// write makes it the current one, and until then the old one is as it was.
// The file is made before the first directory. So its name is durable when
// the names in a directory are.

import { CorruptDiskError, NoDiskError, errorName, lock, readFully, type Backend, type Home, type SyncFile } from "./backend.ts";
import { Codec } from "./codec.ts";
import { SegDisk, type DiskOptions } from "./disk.ts";
import { CURRENT } from "./format.ts";
import { importDisk, type ImportOptions } from "./image.ts";
import { labelOf, newId, type DiskRef } from "./machine.ts";
import { SLOT, findSlot, mustKnow, writeSlots, type Slot } from "./slots.ts";
import type { Point } from "./super.ts";

const MAGIC = "SEGHOME\n", ID = /^[0-9a-f]{32}$/;

interface Ref extends Slot {
	/** The directory of the disk, or null: there is none. */
	dir: string | null;
}

interface CurrentOptions {
	create?: boolean;
	waitMs?: number;
	/** What the caller replaces: a damaged reference, or also one of a newer program. */
	over?: "damaged" | "all";
}

/** The open file `current`. */
class Current {
	#home: Home;
	#file: SyncFile;
	#c = new Codec([2 * SLOT]);
	#ref: Ref = { seq: 0, refuse: 0, ignore: 0, dir: null };
	/** The file has a part of a reference. */
	#begun = false;

	private constructor(home: Home, file: SyncFile) {
		this.#home = home;
		this.#file = file;
	}

	static async open(home: Home, name: string, o: CurrentOptions): Promise<Current> {
		const cur = new Current(home, await lock(home.top, CURRENT, name, !!o.create, o.waitMs));
		try {
			cur.#read(name, o.over);
			return cur;
		} catch (e) {
			cur.close();
			throw e;
		}
	}

	#read(name: string, over?: "damaged" | "all"): void {
		const bytes = new Uint8Array(2 * SLOT), c = this.#c, found = findSlot<Ref>(c, c.buffers[0]!, MAGIC, bytes.subarray(0, readFully(this.#file, bytes, 0)));
		this.#begun = bytes.some((x) => x);
		if (found.state === "unsupported" && over !== "all") mustKnow(name, found.version, found.refuse);
		if (found.state === "ok" && (found.slot.dir === null || ID.test(found.slot.dir))) this.#ref = found.slot;
		// The first reference is in one slot before it is in the other one. So damage to both is not a first write that a cut stopped.
		else if (found.state !== "unsupported" && !over && (found.state === "ok" || [0, SLOT].every((at) => bytes.subarray(at, at + SLOT).some((x) => x)))) {
			throw new CorruptDiskError(`${name}: the file that says where the disk is is damaged`);
		}
	}

	get dir(): string | null {
		return this.#ref.dir;
	}

	/** The files of the disk. */
	async files(name: string): Promise<Backend> {
		if (!this.dir) throw new NoDiskError(name, this.#begun || (await this.#home.dirs()).length ? "partial" : "absent");
		try {
			return await this.#home.dir(this.dir, false);
		} catch (e) {
			if (errorName(e) !== "NotFoundError") throw e;
			throw new CorruptDiskError(`${name}: the directory of the disk is missing`);
		}
	}

	/** The first of the two writes is the step that replaces the disk. After the second one, damage to one slot does not bring the old disk back, so its files can go. */
	set(dir: string | null): void {
		this.#ref = writeSlots(this.#c, this.#c.buffers[0]!, MAGIC, this.#file, { ...this.#ref, dir });
	}

	/** Remove the directories that are not the disk: an old disk, or an import that nobody used. The error of each that stays goes to `failed`. */
	async clean(failed: (e: unknown) => void = () => {}): Promise<void> {
		for (const d of await this.#home.dirs()) if (ID.test(d) && d !== this.dir) await this.#remove(d).catch(failed);
	}

	/** The worker that flushed a disk ends some milliseconds after the disk is closed, and until then its files are in use. */
	async #remove(dir: string): Promise<void> {
		for (let i = 0; ; i++) {
			try {
				return await this.#home.removeDir(dir);
			} catch (e) {
				if (errorName(e) !== "DiskInUseError" || i === 40) throw e;
				await new Promise((r) => setTimeout(r, 25));
			}
		}
	}

	close(): void {
		this.#file.close();
	}
}

/** What a page asks for. It is a plain object, so that it can go to a worker. */
export interface DiskSpec extends DiskRef, Pick<DiskOptions, "ckptBytes" | "maxOpen" | "batch" | "waitMs"> {
	name?: string;
	/** Make the disk if there is none. Only for a new machine: a machine that lost its disk must not start with an empty one. */
	create?: boolean;
	/** Size for a new disk. A disk that is smaller becomes larger; a disk that is larger stays as it is. */
	size: number;
	identity?: string;
	segment?: number;
}

export interface OpenOptions extends DiskOptions {
	/** Write the first content of a new disk, with a format or an import. Without it the disk is empty. The disk is there only when this is complete. */
	make?: (d: SegDisk) => Promise<void>;
}

/** Open the disk of a spec; make it larger, or make a new one, as the spec says. */
export async function openDisk(home: Home, spec: DiskSpec, { make, ...o }: OpenOptions = {}): Promise<{ disk: SegDisk; fresh: boolean }> {
	const { machine, disk: _, name = labelOf(spec), size, identity, segment, create = false, ...rest } = spec;
	const cur = await Current.open(home, name, { create, waitMs: o.waitMs ?? spec.waitMs }), fresh = create && !cur.dir, opts: DiskOptions = { ...rest, ...o, name, machine, create: fresh };
	let disk: SegDisk | null = null, closed = false, made = "";
	/** The lock ends with the disk. */
	const end = (be: Backend): Backend => ({ ...be, end: () => {
		be.end?.();
		if (!closed) cur.close();
		closed = true;
	} });
	try {
		if (fresh) {
			made = newId();
			disk = await SegDisk.open(end(await home.dir(made, true)), opts);
			await (make ? make(disk) : disk.format({ size, identity, segment, machine }));
			if (!disk.complete) throw new Error(`${name}: the disk has no format`);
			cur.set(made);
		} else {
			disk = await complete(end(await cur.files(name)), opts);
			if (disk.size < size) disk.grow(size);
		}
		// In the background: the machine does not wait for it, and the next start does what is left.
		cur.clean().catch(() => {});
		return { disk, fresh };
	} catch (e) {
		disk?.close();
		if (!closed) cur.close();
		closed = true;
		if (made && cur.dir !== made) await home.removeDir(made).catch(() => {});
		throw e;
	}
}

/** Open a disk that was complete. If its files are gone, that is damage: nobody must make a new disk there. */
async function complete(be: Backend, o: DiskOptions): Promise<SegDisk> {
	try {
		return await SegDisk.open(be, o);
	} catch (e) {
		if (errorName(e) !== "NoDiskError") throw e;
		throw new CorruptDiskError(`${o.name}: the files of the disk are missing`);
	}
}

/** An imported disk that is complete and durable, but not yet the disk of the machine. */
export interface Staged {
	dir: string;
	size: number;
	/** The point that the image had; null for a raw image. */
	parent: Point | null;
}

/**
 * Import an image to a new directory. The disk of the machine, if there is
 * one, can run during this, and an error changes nothing on it. The import
 * is not the disk before switchDisk(); the next start of the machine removes
 * an import that nobody used.
 */
export async function stageImport(home: Home, r: DiskRef, stream: ReadableStream<Uint8Array>, o: Omit<ImportOptions, "machine"> & Pick<DiskOptions, "batch" | "maxOpen" | "ckptBytes"> = {}): Promise<Staged> {
	const { batch, maxOpen, ckptBytes, ...image } = o, dir = newId(), name = labelOf(r);
	try {
		await home.top.open(CURRENT, true).then((f) => f.close(), (e) => {
			// The machine runs: the file is there.
			if (errorName(e) !== "DiskInUseError") throw e;
		});
		const d = await SegDisk.open(await home.dir(dir, true), { name, machine: r.machine, create: true, batch, maxOpen, ckptBytes });
		try {
			await importDisk(d, stream, { ...image, machine: r.machine });
			return { dir, size: d.size, parent: d.super.parent };
		} finally {
			d.close();
		}
	} catch (e) {
		await stream.cancel(e).catch(() => {});
		await home.removeDir(dir).catch(() => {});
		throw e;
	}
}

/**
 * Make an import the disk of the machine, in one durable step, and remove
 * the old disk. The machine must not run: a DiskInUseError. This also goes
 * over a damaged disk, but not over the disk of a newer program.
 */
export async function switchDisk(home: Home, r: DiskRef, dir: string, waitMs?: number): Promise<void> {
	const name = labelOf(r), cur = await Current.open(home, name, { waitMs, over: "damaged" });
	try {
		const be = await home.dir(dir, false).catch((e) => {
			throw errorName(e) === "NotFoundError" ? new NoDiskError(name, "absent") : e;
		});
		(await SegDisk.open(be, { name, machine: r.machine, waitMs })).close();
		if (cur.dir) await newerDisk(await cur.files(name).catch(() => null), name);
		cur.set(dir);
		await cur.clean();
	} finally {
		cur.close();
	}
}

/** An UnsupportedDiskError if a newer program made the disk that a switch would remove. */
async function newerDisk(be: Backend | null, name: string): Promise<void> {
	if (!be) return;
	try {
		(await SegDisk.open(be, { name })).close();
	} catch (e) {
		if (errorName(e) === "UnsupportedDiskError") throw e;
	}
}

/** Remove an import that is not the disk. */
export async function dropImport(home: Home, dir: string): Promise<void> {
	await home.removeDir(dir);
}

/**
 * Remove disks of each version, complete or not: all, or none if one of them
 * is in use (a DiskInUseError). After the first step there is no disk, also
 * if the removal of the files does not end. Files that stay are an error.
 */
export async function removeDisks(all: { home: Home; ref: DiskRef }[], waitMs?: number): Promise<void> {
	const open: Current[] = [];
	try {
		for (const { home, ref } of all) open.push(await Current.open(home, labelOf(ref), { waitMs, over: "all" }));
		for (const cur of open) cur.set(null);
		for (const cur of open) await cur.clean((e) => { throw e; });
	} finally {
		for (const cur of open) cur.close();
	}
	for (const { home } of all) await home.top.remove(CURRENT);
}
