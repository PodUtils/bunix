// SPDX-License-Identifier: 0BSD
// The machines of this browser. One address of a site can hold several. Each
// has an id, and all that belongs to it is under that id: the disk, the saved
// memory, the screen, the settings, the network address and the release that
// it was made with.
//
//   machines/ID/machine.json    the record below
//   machines/ID/release.json    the release that it starts with
//   machines/ID/previous.json   the one before, until the new one has reached a prompt
//   machines/ID/disks/          disk/
//   machines/ID/ram/            the saved memory (mem/)
//   machines/ID/screen
//
// The files are beside the disks, in their storage bucket (disk/, place.ts). A machine is there when
// its record says "ready". One that setup makes has `setup` in its record: it is not there for the
// user yet, but nothing of it is lost (setup/state.ts). Any other directory is work that was cut, and
// it is removed.

import { newId, type DiskRef } from "../../disk/src/machine.ts";
import type { SetupRecord } from "./setup/state.ts";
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
	/** The hash of release.json. */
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
	/** Where setup is. Not there: the machine is complete. */
	setup?: SetupRecord | null;
	/** How many visits went on from the saved memory, and how many started from the disk. */
	visits: { resumed: number; started: number };
	/** What really started, from the guest itself. */
	started: { at: number; kernel: string | null; cpus: number | null; memoryMiB: number | null } | null;
}

type Which = "release" | "previous";
type Dir = FileSystemDirectoryHandle;
type Listed = Dir & { keys(): AsyncIterable<string> };

const TOP = "machines";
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
		if (!text) return null;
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

	/** All records. One that cannot be read does not hide the others; if there is no other, it is the answer. */
	async #all(): Promise<MachineRecord[]> {
		const out: MachineRecord[] = [];
		let bad: unknown;
		for (const id of await this.#ids()) {
			const r = await this.get(id).catch((e) => void (bad ??= e));
			if (r) out.push(r);
		}
		if (bad && !out.length) throw bad;
		return out.sort((a, b) => b.used - a.used);
	}

	/** The machines that are ready, the last used one first. */
	async list(): Promise<MachineRecord[]> {
		return (await this.#all()).filter((r) => r.state === "ready");
	}
	/** The machines whose setup can go on, the newest first. */
	async unfinished(): Promise<MachineRecord[]> {
		return (await this.#all()).filter((r) => r.state !== "ready" && r.setup);
	}

	/** A new machine, which is there for the user only after made(). */
	async create(o: { id?: MachineId; release: Release; system: string; parent?: MachineRecord["parent"]; memoryMiB?: number | null } & Pick<MachineRecord, "diskGiB" | "name" | "title" | "setup">): Promise<MachineRecord> {
		const id = o.id ?? newId(), text = JSON.stringify(o.release), now = this.#now();
		const r: MachineRecord = {
			format: 1, id, state: "making", created: now, used: now, mac: newMac(), parent: o.parent ?? null, system: o.system,
			release: await digestOf(new TextEncoder().encode(text)), previous: null, refused: null, memoryMiB: o.memoryMiB ?? null, diskGiB: o.diskGiB ?? null,
			...(o.name ? { name: o.name } : {}), ...(o.title ? { title: o.title } : {}), ...(o.setup ? { setup: o.setup } : {}), visits: { resumed: 0, started: 0 }, started: null,
		};
		await this.#write(id, "release.json", text);
		await this.save(r);
		return r;
	}

	async release(id: MachineId, which: Which = "release"): Promise<Release | null> {
		const text = await this.#read(id, `${which}.json`);
		return text ? parseRelease(text) : null;
	}

	/** Give the machine another release for its next start. The one that worked stays as "previous". */
	async tryRelease(r: MachineRecord, next: Release): Promise<MachineRecord> {
		const text = JSON.stringify(next), now = await this.#read(r.id, "release.json");
		// A machine whose release was never proven keeps the older one that was.
		if (!r.previous && now) await this.#write(r.id, "previous.json", now);
		const out: MachineRecord = { ...r, previous: r.previous ?? r.release, release: await digestOf(new TextEncoder().encode(text)) };
		await this.#write(r.id, "release.json", text);
		await this.save(out);
		return out;
	}

	/** The user can work with the machine from now on, so it must be there at the next visit. Setup says it at its own end. */
	async made(r: MachineRecord): Promise<MachineRecord> {
		const out: MachineRecord = { ...r, state: r.setup ? "making" : "ready", used: this.#now() };
		await this.save(out);
		return out;
	}

	/** The guest has answered after a start. So its release is good for this machine. */
	async proven(r: MachineRecord, resumed: boolean, started: MachineRecord["started"]): Promise<MachineRecord> {
		const { visits: v } = r, visits = { resumed: v.resumed + (resumed ? 1 : 0), started: v.started + (resumed ? 0 : 1) };
		const out: MachineRecord = { ...r, state: r.setup ? "making" : "ready", used: this.#now(), previous: null, visits, started };
		await this.save(out);
		if (r.previous) await (await this.#dir(r.id)).removeEntry("previous.json").catch(() => {});
		return out;
	}

	/** The new release did not reach the prompt: go back to the one that did. */
	async goBack(r: MachineRecord): Promise<MachineRecord> {
		const old = await this.#read(r.id, "previous.json");
		if (!r.previous || !old) return r;
		await this.#write(r.id, "release.json", old);
		const out: MachineRecord = { ...r, release: r.previous, previous: null, refused: r.release };
		await this.save(out);
		return out;
	}

	async screen(id: MachineId): Promise<string> {
		return await this.#read(id, "screen") ?? "";
	}
	async keepScreen(id: MachineId, text: string): Promise<void> {
		await this.#write(id, "screen", text);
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

	/** Setup has ended, and the machine is there for the user. */
	async finished(r: MachineRecord): Promise<MachineRecord> {
		const { setup: _, ...rest } = r;
		return this.made(rest);
	}

	/** Remove what a cut creation or import left. `free` runs the work if no tab has the machine. */
	async sweep(free: (id: MachineId, work: () => Promise<void>) => Promise<void>): Promise<void> {
		for (const id of await this.#ids()) await free(id, async () => {
			const r = await this.get(id);
			if (r?.state !== "ready" && !r?.setup) await this.remove(id);
		});
	}

	/** The names of all content that the machines need, also those that another tab makes now. */
	async needs(): Promise<Set<Digest>> {
		const out = new Set<Digest>();
		for (const id of await this.#ids()) {
			const r = await this.get(id);
			for (const which of ["release", "previous"] as const) {
				const m = await this.release(id, which);
				for (const d of Object.keys(m?.parts ?? {})) out.add(d);
				if (r?.[which]) out.add(r[which]);
			}
		}
		return out;
	}
}
