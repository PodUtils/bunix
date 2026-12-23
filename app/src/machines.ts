// SPDX-License-Identifier: 0BSD
// The machines of this browser. One address of a site can hold several. Each
// has an id, and all that belongs to it is under that id: the disk, the saved
// memory, the screen, the settings, the network address and the release that
// it was made with.
//
//   machines/ID/machine.json    the record below
//   machines/ID/release-HASH.json   a release that the record names
//   machines/ID/disks/          disk/
//   machines/ID/ram/            the saved memory, with the text of the terminal (mem/)
//
// The files are beside the disks, in their storage bucket (disk/, place.ts). A machine is there when
// its record says "ready". One that setup makes has `setup` in its record: it is not there for the
// user yet, but nothing of it is lost (setup/state.ts). Any other directory is work that was cut, and
// it is removed.

import { newId, type DiskRef } from "../../disk/src/machine.ts";
import { CodedError, faultOf, type Code } from "../../mem/src/codes.ts";
import type { SetupRecord } from "./setup/state.ts";
import { digestOf, isDigest, parseRelease, sameList, type Digest, type Release } from "./release.ts";

export type MachineId = string;

export interface MachineRecord {
	format: 2;
	id: MachineId;
	/** `making`: no user worked with it yet. `gone`: the user erased it, and its files are on their way out. */
	state: "making" | "ready" | "gone";
	/** The tab that has the machine writes a new number here. A tab that stood still and lost the machine has the old one, and its late writes do not count. */
	owner?: string;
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
	/** The same for the disk. The size of a disk stays as it was made. */
	diskGiB?: number | null;
	/** What the machine is, for example bunix-debian-13.8-desktop, and a name of the user for it. */
	name?: string;
	title?: string;
	/** The programs that setup put in, by their ids in the release. The look of the page uses them. */
	features?: string[];
	/** Where setup is. Not there: the machine is complete. */
	setup?: SetupRecord | null;
	/** How many visits went on from the saved memory, and how many started from the disk. */
	visits: { resumed: number; started: number };
	/** What really started, from the guest itself. */
	started: { at: number; kernel: string | null; cpus: number | null; memoryMiB: number | null } | null;
}

type Which = "release" | "previous";
const releaseFile = (d: Digest): string => `release-${d}.json`;
type Dir = FileSystemDirectoryHandle;
type Listed = Dir & { keys(): AsyncIterable<string> };

const TOP = "machines", RECORD = "machine.json", FORMAT = 2;
export const diskRef = (id: MachineId): DiskRef => ({ machine: id });
export const ramPath = (id: MachineId): string => `${TOP}/${id}/ram`;
export const lockName = (id: MachineId): string => `${LOCKS}${id}`;
/** Each machine that runs holds a lock with this start of the name. */
export const LOCKS = "bunix-machine-";

const hex = (n: number): string => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, "0")).join("");
/** Locally administered, and with the start that the SDK uses. */
export const newMac = (): string => `52:54:00:${hex(3).match(/../g)!.join(":")}`;
export const isId = (s: string | null): s is MachineId => !!s && /^[0-9a-f]{32}$/.test(s);

/** What the changes on a disk lie on. Under another image or with other layers, the files of the user would be wrong. */
export interface Base {
	image: Digest;
	/** The lowest one first. */
	layers: Digest[];
}
/** The text in the superblock of a disk: its base. The disk itself says which machine owns it. */
export const baseText = ({ image, layers }: Base): string => JSON.stringify({ bunix: 1, image, ...(layers.length ? { layers } : {}) });
/** Null: the disk is not one that this page knows. */
export function baseOf(text: string): Base | null {
	try {
		const { bunix, image, layers = [] } = JSON.parse(text) as { bunix: number } & Base;
		return bunix === 1 && isDigest(image) && Array.isArray(layers) && layers.every(isDigest) ? { image, layers } : null;
	} catch {
		return null;
	}
}
export const sameBase = (a: Base, b: Base): boolean => a.image === b.image && sameList(a.layers, b.layers);

/** The last change of a setup: the machine is ready, it keeps the names of its features, and the setup leaves the record. All at once. */
export const setupEnd = (r: MachineRecord, now: number): Partial<MachineRecord> => ({ state: "ready", setup: undefined, used: now, features: r.setup ? Object.keys(r.setup.done) : r.features });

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

	/** The browser puts the new content in place when the file closes: a cut leaves the old one. Without `create`, a machine that was erased stays erased. */
	async #write(id: MachineId, name: string, text: string, create = false): Promise<void> {
		const w = await (await (await this.#dir(id, create)).getFileHandle(name, { create: true })).createWritable();
		await w.write(text);
		await w.close();
	}

	async get(id: MachineId): Promise<MachineRecord | null> {
		const text = await this.#read(id, RECORD);
		if (!text) return null;
		const r = JSON.parse(text) as MachineRecord;
		const fault = (code: Code) => Object.assign(new Error(`machine ${id}: format ${r.format}`), { code, detail: `the record has the format ${r.format}`, machine: id });
		if (r.format < FORMAT) throw fault("release-old");
		if (r.format !== FORMAT) throw fault("disk-unsupported");
		return r;
	}

	/** Write the record as it is. Only for this class and its tests: all others use change(). */
	async save(r: MachineRecord): Promise<void> {
		await this.#write(r.id, RECORD, JSON.stringify(r));
	}

	/** One change of a record at a time, in all tabs. Nobody takes this lock by force. */
	#locked<T>(id: MachineId, work: () => Promise<T>): Promise<T> {
		return navigator.locks.request(`record ${id}`, work) as Promise<T>;
	}

	/** This tab has the lock of the machine, and from now on only its writes count. Null: the machine is not there any more, or it is cut work. A setup that can go on is there. */
	enter(id: MachineId): Promise<MachineRecord | null> {
		return this.#locked(id, async () => {
			const r = await this.get(id);
			if (r?.state !== "ready" && !(r?.state === "making" && r.setup)) return null;
			const mine = { ...r, owner: hex(8) };
			// On a full drive the machine starts all the same.
			return this.save(mine).then(() => mine, (e) => { if (faultOf(e).code !== "disk-full") throw e; return r; });
		});
	}

	/** Change the record `r` that this tab has, and first write `file` beside it. Releases that the new record does not name go away. */
	change(r: MachineRecord, change: Partial<MachineRecord>, file?: { name: string; text: string }): Promise<MachineRecord> {
		return this.#locked(r.id, async () => {
			this.#check(await this.get(r.id), r.owner);
			if (file) await this.#write(r.id, file.name, file.text);
			const next = { ...r, ...change };
			await this.save(next);
			const dir = await this.#dir(r.id), keep = [next.release, next.previous].flatMap((d) => (d ? [releaseFile(d)] : []));
			for await (const n of (dir as Listed).keys()) if (n.startsWith("release-") && !keep.includes(n)) await dir.removeEntry(n).catch(() => {});
			return next;
		});
	}

	#check(now: MachineRecord | null, owner: string | undefined): void {
		if (!now || now.state === "gone" || now.owner !== owner) throw new CodedError("state", "another tab has this machine, or it is erased");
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
	 * All records, the last used one first. A record that this page cannot read
	 * does not hide the others: `bad` gets its id and why. If there is no other
	 * one, the first such fault is the result: a browser with a machine that
	 * cannot be read is not an empty browser.
	 */
	async #all(bad: (id: MachineId, e: unknown) => void): Promise<MachineRecord[]> {
		const out: MachineRecord[] = [], faults: unknown[] = [];
		for (const id of await this.#ids()) {
			try {
				const r = await this.get(id);
				if (r) out.push(r);
			} catch (e) {
				faults.push(e);
				bad(id, e);
			}
		}
		if (!out.length && faults.length) throw faults[0];
		return out.sort((a, b) => b.used - a.used);
	}

	/** The machines that are ready. */
	async list(bad: (id: MachineId, e: unknown) => void = () => {}): Promise<MachineRecord[]> {
		return (await this.#all(bad)).filter((r) => r.state === "ready");
	}
	/** The machines whose setup can go on. */
	async unfinished(): Promise<MachineRecord[]> {
		return (await this.#all(() => {})).filter((r) => r.state === "making" && r.setup);
	}

	/** A new machine, which is there for the user only after made(). */
	async create(o: { id?: MachineId; release: Release; system: string; parent?: MachineRecord["parent"]; memoryMiB?: number | null } & Pick<MachineRecord, "diskGiB" | "name" | "title" | "setup">): Promise<MachineRecord> {
		const id = o.id ?? newId(), text = JSON.stringify(o.release), now = this.#now();
		const r: MachineRecord = {
			format: FORMAT, id, state: "making", owner: hex(8), created: now, used: now, mac: newMac(), parent: o.parent ?? null, system: o.system,
			release: await digestOf(new TextEncoder().encode(text)), previous: null, refused: null, memoryMiB: o.memoryMiB ?? null, diskGiB: o.diskGiB ?? null,
			...(o.name ? { name: o.name } : {}), ...(o.title ? { title: o.title } : {}), ...(o.setup ? { setup: o.setup } : {}), visits: { resumed: 0, started: 0 }, started: null,
		};
		// The record first: a directory without one belongs to nobody that this page knows.
		await this.#write(id, RECORD, JSON.stringify(r), true);
		await this.#write(id, releaseFile(r.release), text);
		return r;
	}

	/** Null: the file is not there, or a power cut damaged it. */
	async release(id: MachineId, which: Which = "release"): Promise<Release | null> {
		const d = (await this.get(id))?.[which], text = d ? await this.#read(id, releaseFile(d)) : null;
		return text && await digestOf(new TextEncoder().encode(text)) === d ? parseRelease(text) : null;
	}

	/**
	 * The release for the next start. A power cut can take the file of a new
	 * one: then the older one that worked comes back, and the new one can be
	 * tried again. `site` gets a release by its hash, if both are gone.
	 */
	async startWith(r: MachineRecord, site: (d: Digest) => Promise<Release>): Promise<{ record: MachineRecord; release: Release }> {
		const now = await this.release(r.id);
		if (now) return { record: r, release: now };
		const old = await this.release(r.id, "previous");
		if (old) return { record: (await this.goBack(r, null))!, release: old };
		const release = await site(r.release);
		// The clean-up of the content looks here for what the machine needs.
		return { record: await this.change(r, {}, { name: releaseFile(r.release), text: JSON.stringify(release) }), release };
	}

	/**
	 * Give the machine another release for its next start. The one that worked
	 * stays as "previous". The change is one write of the record: a cut before
	 * it leaves the old release, and after it the new one is on trial.
	 */
	async tryRelease(r: MachineRecord, next: Release): Promise<MachineRecord> {
		const text = JSON.stringify(next), release = await digestOf(new TextEncoder().encode(text));
		// A machine whose release was never proven keeps the older one that was.
		return this.change(r, { previous: r.previous ?? r.release, release }, { name: releaseFile(release), text });
	}

	/** The user can work with the machine from now on, so it must be there at the next visit. Setup says it at its own end (finished). */
	made(r: MachineRecord): Promise<MachineRecord> {
		return this.change(r, { state: r.setup ? "making" : "ready", used: this.#now() });
	}

	/** The guest has answered after a start. So its release is good for this machine. */
	proven(r: MachineRecord, resumed: boolean, started: MachineRecord["started"]): Promise<MachineRecord> {
		const { visits: v } = r, visits = { resumed: v.resumed + (resumed ? 1 : 0), started: v.started + (resumed ? 0 : 1) };
		return this.change(r, { state: r.setup ? "making" : "ready", used: this.#now(), previous: null, visits, started });
	}

	/** The new release did not reach the prompt: go back to the one that did. Null: that one is not there. */
	async goBack(r: MachineRecord, refused: Digest | null = r.release): Promise<MachineRecord | null> {
		if (!r.previous || !(await this.release(r.id, "previous"))) return null;
		return this.change(r, { release: r.previous, previous: null, refused });
	}

	/**
	 * Delete a machine. First its record says that it is gone, and it goes as
	 * the last one: a cut between them leaves work for sweep(). The caller has
	 * the lock of the machine. `r`: the record that the caller has. If another
	 * tab had the machine after that, it stays.
	 */
	async remove(id: MachineId, r: MachineRecord | null = null): Promise<void> {
		const top = await (await this.#root()).getDirectoryHandle(TOP, { create: true });
		try {
			const dir = await top.getDirectoryHandle(id) as Listed;
			await this.#locked(id, async () => {
				const now = await this.get(id).catch(() => null);
				if (now && r) this.#check(now, r.owner);
				// Only a machine that the user has, and a setup that could go on, need the mark. The others are cut work already, and a full drive takes no mark.
				if (now?.state !== "ready" && !now?.setup) return;
				await this.save({ ...now, state: "gone" }).catch(async (e) => {
					if (now.setup) return;
					// The saved memory makes the space: a machine can lose it and still start.
					await dir.removeEntry("ram", { recursive: true }).catch(() => { throw e; });
					await this.save({ ...now, state: "gone" });
				});
			});
			await this.onRemove(id);
			for await (const n of dir.keys()) if (n !== RECORD) await dir.removeEntry(n, { recursive: true });
			await top.removeEntry(id, { recursive: true });
		} catch (e) {
			if (!missing(e)) throw e;
		}
	}

	/** Setup has ended, and the machine is there for the user. */
	finished(r: MachineRecord): Promise<MachineRecord> {
		return this.change(r, setupEnd(r, this.#now()));
	}

	/**
	 * Remove what a cut creation, import or removal left: only machines whose
	 * record says so, and that this page can read. A setup goes on later, so
	 * it is no cut work. `free` runs the work if no tab has the machine.
	 * `bad`: this one cannot be removed now.
	 */
	async sweep(free: (id: MachineId, work: () => Promise<void>) => Promise<unknown>, bad: (id: MachineId, e: unknown) => void = () => {}): Promise<void> {
		const cut = async (id: MachineId) => {
			const r = await this.get(id).catch(() => null);
			return r?.state === "gone" || r?.state === "making" && !r.setup;
		};
		for (const id of await this.#ids()) if (await cut(id)) await free(id, async () => {
			if (await cut(id)) await this.remove(id);
		}).catch((e) => bad(id, e));
	}

	/** The names of all content that the machines need, also those that another tab makes now. An error: nobody knows, so nothing can go. */
	async needs(): Promise<Set<Digest>> {
		const out = new Set<Digest>();
		for (const id of await this.#ids()) {
			const r = await this.get(id);
			for (const which of ["release", "previous"] as const) {
				const m = await this.release(id, which);
				if (!m && which === "release" && r?.state === "ready") throw new Error(`machine ${id} has no release`);
				for (const d of names(m)) out.add(d);
				if (r?.[which]) out.add(r[which]);
			}
		}
		return out;
	}
}
