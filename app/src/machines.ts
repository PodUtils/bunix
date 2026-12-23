// SPDX-License-Identifier: 0BSD
// The machines of this browser. One address of a site can hold several. Each
// has an id, and all that belongs to it is under that id: the disk, the saved
// memory, the screen, the settings, the network address and the release that
// it was made with.
//
//   machines-2/ID/machine.json    the record below
//   machines-2/ID/release-HASH.json   a release that the record names
//   machines-2/ID/disks/          disk/
//   machines-2/ID/ram/            the saved memory, with the text of the terminal (mem/)
//
// Machines of the first public versions are in machines/ (versions.ts).
//
// The files are beside the disks, in their storage bucket (disk/, place.ts). A machine is there when
// its record says "ready". A directory without such a record is work that was
// cut, and it is removed.

import { newId, type DiskRef } from "../../disk/src/machine.ts";
import { digestOf, isDigest, parseRelease, type Digest, type Release } from "./release.ts";

export type MachineId = string;

export interface MachineRecord {
	format: 1;
	id: MachineId;
	state: "making" | "ready";
	/** ms since the epoch. */
	created: number;
	used: number;
	/** The network address, for the time when machines of one page see each other. */
	mac: string;
	/** What this machine is a copy of: the golden machine of a release, or a saved file of a machine. */
	parent: { golden: Digest } | { machine: MachineId; saved: number } | null;
	system: string;
	/** The hash of the release that it starts with. */
	release: Digest;
	previous: Digest | null;
	/** The new release did not reach a prompt with this machine, so it is not tried again. */
	refused: Digest | null;
	/** The size of memory that the user asked for; null: that of the system. */
	memoryMiB: number | null;
	/** How many visits went on from the saved memory, and how many started from the disk. */
	visits: { resumed: number; started: number };
	/** What really started, from the guest itself. */
	started: { at: number; kernel: string | null; cpus: number | null; memoryMiB: number | null } | null;
}

type Which = "release" | "previous";
const releaseFile = (d: Digest): string => `release-${d}.json`;
type Dir = FileSystemDirectoryHandle;
type Listed = Dir & { keys(): AsyncIterable<string> };

/** Also in disk/src/place.ts. */
const TOP = "machines-2";
export const diskRef = (id: MachineId): DiskRef => ({ machine: id });
export const ramPath = (id: MachineId): string => `${TOP}/${id}/ram`;
export const lockName = (id: MachineId): string => `${LOCKS}${id}`;
/** Each machine that runs holds a lock with this start of the name. */
export const LOCKS = "bunix-machine-";

const hex = (n: number): string => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, "0")).join("");
/** Locally administered, and with the start that the SDK uses. */
export const newMac = (): string => `52:54:00:${hex(3).match(/../g)!.join(":")}`;
export const isId = (s: string | null): s is MachineId => !!s && /^[0-9a-f]{32}$/.test(s);

/** The text in the superblock of a disk: the image that the changes on it lie on. The disk itself says which machine owns it. */
export const imageText = (image: Digest): string => JSON.stringify({ bunix: 1, image });
/** Null: the disk is not one that this page knows. */
export function imageOf(text: string): Digest | null {
	try {
		const o = JSON.parse(text) as { bunix: number; image: Digest };
		return o.bunix === 1 && isDigest(o.image) ? o.image : null;
	} catch {
		return null;
	}
}

/** The names of all parts of a release, and of the places of their chunks. */
export const names = (r: Release | null): Digest[] => Object.entries(r?.parts ?? {}).flatMap(([d, p]) => (p.tree ? [d, p.tree] : [d]));

const missing = (e: unknown) => (e as Error)?.name === "NotFoundError";

export class Machines {
	/** Called for each machine that goes away, before its files do. */
	onRemove: (id: MachineId) => Promise<void> = async () => {};
	#root: () => Promise<Dir>;
	#now: () => number;

	/** `root`: the directory of the storage bucket. */
	constructor(root: () => Promise<Dir>, now: () => number = Date.now) {
		this.#root = root;
		this.#now = now;
	}

	async #dir(id: MachineId, create = false): Promise<Dir> {
		return (await (await this.#root()).getDirectoryHandle(TOP, { create })).getDirectoryHandle(id, { create });
	}

	/** Null: there is no such file. Any other failure is a failure, not an empty browser. */
	async #read(id: MachineId, name: string): Promise<string | null> {
		try {
			return await (await (await (await this.#dir(id)).getFileHandle(name)).getFile()).text();
		} catch (e) {
			if (missing(e)) return null;
			throw e;
		}
	}

	/** The browser puts the new content in place when the file closes: a cut leaves the old one. */
	async #write(id: MachineId, name: string, text: string): Promise<void> {
		const w = await (await (await this.#dir(id, true)).getFileHandle(name, { create: true })).createWritable();
		await w.write(text);
		await w.close();
	}

	async get(id: MachineId): Promise<MachineRecord | null> {
		const text = await this.#read(id, "machine.json");
		if (text === null) return null;
		// A power cut can leave an empty file. Its disk is still there, so this is no cut work that anybody may remove.
		if (!text) throw Object.assign(new Error(`machine ${id}: an empty record`), { code: "disk-damaged", detail: "the record of the machine is empty" });
		const r = JSON.parse(text) as MachineRecord;
		if (r.format !== 1) throw Object.assign(new Error(`machine ${id}: format ${r.format}`), { code: "disk-unsupported", detail: `the record has the format ${r.format}` });
		return r;
	}

	async save(r: MachineRecord): Promise<void> {
		await this.#write(r.id, "machine.json", JSON.stringify(r));
	}

	async #ids(): Promise<MachineId[]> {
		const ids: MachineId[] = [];
		try {
			for await (const id of (await (await this.#root()).getDirectoryHandle(TOP) as Listed).keys()) if (isId(id)) ids.push(id);
		} catch (e) {
			if (!missing(e)) throw e;
		}
		return ids;
	}

	/**
	 * The machines that are ready, the last used one first. A record that this
	 * page cannot read does not hide the others: `bad` gets its id and why. If
	 * there is no other one, the first such fault is the result: a browser with
	 * a machine that cannot be read is not an empty browser.
	 */
	async list(bad: (id: MachineId, e: unknown) => void = () => {}): Promise<MachineRecord[]> {
		const out: MachineRecord[] = [], faults: unknown[] = [];
		for (const id of await this.#ids()) {
			try {
				const r = await this.get(id);
				if (r?.state === "ready") out.push(r);
			} catch (e) {
				faults.push(e);
				bad(id, e);
			}
		}
		if (!out.length && faults.length) throw faults[0];
		return out.sort((a, b) => b.used - a.used);
	}

	/** A new machine, which is there for the user only after made(). */
	async create(o: { id?: MachineId; release: Release; system: string; parent?: MachineRecord["parent"]; memoryMiB?: number | null }): Promise<MachineRecord> {
		const id = o.id ?? newId(), text = JSON.stringify(o.release), now = this.#now();
		const r: MachineRecord = {
			format: 1, id, state: "making", created: now, used: now, mac: newMac(), parent: o.parent ?? null, system: o.system,
			release: await digestOf(new TextEncoder().encode(text)), previous: null, refused: null, memoryMiB: o.memoryMiB ?? null, visits: { resumed: 0, started: 0 }, started: null,
		};
		// After an error the caller removes what it made, and that must never be another machine.
		if ((await this.#ids()).includes(id)) throw Object.assign(new Error(`machine ${id} is there`), { code: "state", detail: `machine ${id} is there` });
		await this.#write(id, releaseFile(r.release), text);
		await this.save(r);
		return r;
	}

	async release(id: MachineId, which: Which = "release"): Promise<Release | null> {
		const d = (await this.get(id))?.[which], text = d ? await this.#read(id, releaseFile(d)) : null;
		return text ? parseRelease(text) : null;
	}

	/**
	 * Give the machine another release for its next start. The one that worked
	 * stays as "previous". The change is one write of the record: a cut before
	 * it leaves the old release, and after it the new one is on trial.
	 */
	async tryRelease(r: MachineRecord, next: Release): Promise<MachineRecord> {
		const text = JSON.stringify(next), release = await digestOf(new TextEncoder().encode(text));
		await this.#write(r.id, releaseFile(release), text);
		// A machine whose release was never proven keeps the older one that was.
		return this.#changed({ ...r, previous: r.previous ?? r.release, release });
	}

	/** Save the record, and remove the releases that it does not name. */
	async #changed(r: MachineRecord): Promise<MachineRecord> {
		await this.save(r);
		const dir = await this.#dir(r.id), keep = [r.release, r.previous].flatMap((d) => (d ? [releaseFile(d)] : []));
		for await (const n of (dir as Listed).keys()) if (n.startsWith("release-") && !keep.includes(n)) await dir.removeEntry(n).catch(() => {});
		return r;
	}

	/** The user can work with the machine from now on, so it must be there at the next visit. */
	async made(r: MachineRecord): Promise<MachineRecord> {
		const out: MachineRecord = { ...r, state: "ready", used: this.#now() };
		await this.save(out);
		return out;
	}

	/** The guest has answered after a start. So its release is good for this machine. */
	async proven(r: MachineRecord, resumed: boolean, started: MachineRecord["started"]): Promise<MachineRecord> {
		const { visits: v } = r, visits = { resumed: v.resumed + (resumed ? 1 : 0), started: v.started + (resumed ? 0 : 1) };
		return this.#changed({ ...r, state: "ready", used: this.#now(), previous: null, visits, started });
	}

	/** The new release did not reach the prompt: go back to the one that did. */
	async goBack(r: MachineRecord): Promise<MachineRecord> {
		if (!r.previous || !(await this.#read(r.id, releaseFile(r.previous)))) return r;
		return this.#changed({ ...r, release: r.previous, previous: null, refused: r.release });
	}

	/** Delete a machine. The record goes first: from then on it is not there. */
	async remove(id: MachineId): Promise<void> {
		const top = await (await this.#root()).getDirectoryHandle(TOP, { create: true });
		try {
			await (await top.getDirectoryHandle(id)).removeEntry("machine.json").catch((e) => { if (!missing(e)) throw e; });
			await this.onRemove(id);
			await top.removeEntry(id, { recursive: true });
		} catch (e) {
			if (!missing(e)) throw e;
		}
	}

	/** Remove what a cut creation or import left. `free` runs the work if no tab has the machine. */
	async sweep(free: (id: MachineId, work: () => Promise<void>) => Promise<void>): Promise<void> {
		for (const id of await this.#ids()) if (await this.get(id).then(() => true, () => false)) await free(id, async () => {
			// A record of a newer page is no cut work.
			if ((await this.get(id))?.state !== "ready") await this.remove(id);
		});
	}

	/** The names of all content that the machines need, also those that another tab makes now. */
	async needs(): Promise<Set<Digest>> {
		const out = new Set<Digest>();
		for (const id of await this.#ids()) {
			const r = await this.get(id);
			for (const which of ["release", "previous"] as const) {
				const m = await this.release(id, which);
				// Without its release nobody knows what the machine needs, and then nothing may go.
				if (r?.[which] && !m) throw new Error(`the ${which} of machine ${id} is missing`);
				for (const d of names(m)) out.add(d);
				if (r?.[which]) out.add(r[which]);
			}
		}
		return out;
	}
}
