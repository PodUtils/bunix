// SPDX-License-Identifier: 0BSD
// The machines of this browser. One address of a site can hold several. Each
// has an id, and all that belongs to it is under that id: the disk, the saved
// memory, the screen, the settings, the network address and the release that
// it was made with.
//
//   machines/ID/machine.json    the record below
//   machines/ID/setup.json      the same record, while setup makes the machine (setup/state.ts)
//   machines/ID/release-HASH.json   a release that the record names
//   machines/ID/disks/          disk/
//   machines/ID/ram/            the saved memory, with the text of the terminal (mem/)
//
// The files are beside the disks, in their storage bucket (disk/, place.ts). A machine is there when
// its record says "ready". One that setup makes is not there for the user yet, but nothing of it is
// lost. Its record has another name, because an older page of this site removes each machine whose
// machine.json says something else than "ready". Any other directory is work that was cut, and it is
// removed.

import { newId, type DiskRef } from "../../disk/src/machine.ts";
import { CodedError, faultOf, type Code } from "../../mem/src/codes.ts";
import type { SetupRecord } from "./setup/state.ts";
import { digestOf, isDigest, parseRelease, type Digest, type Release } from "./release.ts";

export type MachineId = string;

export interface MachineRecord {
	format: 1;
	id: MachineId;
	/** `making`: no user worked with it yet. `gone`: the user erased it, and its files are on their way out. */
	state: "making" | "ready" | "gone";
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
	/** A change of its programs that has begun and not ended (setup/change.ts). */
	change?: { add: string[]; remove: string[] };
	/** Where setup is. Not there: the machine is complete. */
	setup?: SetupRecord | null;
	/** How many visits went on from the saved memory, and how many started from the disk. */
	visits: { resumed: number; started: number };
	/** What really started, from the guest itself. */
	started: { at: number; kernel: string | null; cpus: number | null; memoryMiB: number | null } | null;
}

type Which = "release" | "previous";
const releaseFile = (d: Digest): string => `release-${d}.json`, OLD_NAMES = ["release.json", "previous.json"];
type Dir = FileSystemDirectoryHandle;
type Listed = Dir & { keys(): AsyncIterable<string> };

const TOP = "machines", RECORD = "machine.json", SETUP = "setup.json";
/** Older pages of the site read the same records, for machines that only they can run. One record with another number, or with another state than theirs, makes them blind for all. */
const FORMAT = 1;
/** The wait for a change by another tab. Longer: that tab stands still. */
const CHANGE_MS = 20_000;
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

/** The last change of a setup: the machine is ready, it keeps the names of its features, and the setup leaves the record. All at once. */
export const setupEnd = (r: MachineRecord, now: number): Partial<MachineRecord> => ({ state: "ready", setup: undefined, used: now, visits: { resumed: 0, started: 0 }, features: r.setup ? Object.keys(r.setup.done) : r.features });

/** The names of all parts of a release, and of the places of their chunks. */
export const names = (r: Release | null): Digest[] => Object.entries(r?.parts ?? {}).flatMap(([d, p]) => (p.tree ? [d, p.tree] : [d]));

const missing = (e: unknown) => (e as Error)?.name === "NotFoundError";

export class Machines {
	/** Called for each machine that goes away, before its files do. */
	onRemove: (id: MachineId) => Promise<void> = async () => {};
	#root: () => Promise<Dir>;
	#now: () => number;
	#mine: (id: MachineId) => Promise<boolean>;

	/** `root`: the directory of the storage bucket. `mine`: this tab has the lock of the machine at this moment. */
	constructor(root: () => Promise<Dir>, now: () => number = Date.now, mine: (id: MachineId) => Promise<boolean> = async () => true) {
		this.#root = root;
		this.#now = now;
		this.#mine = mine;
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
		if (text === null) return this.#setup(id);
		// A power cut can leave an empty file. Its disk is still there, so this is no cut work that anybody may remove.
		if (!text) throw Object.assign(new Error(`machine ${id}: an empty record`), { code: "disk-damaged", detail: "the record of the machine is empty", machine: id });
		let r: MachineRecord;
		try {
			r = JSON.parse(text) as MachineRecord;
		} catch {
			throw Object.assign(new Error(`machine ${id}: a damaged record`), { code: "disk-damaged", detail: "the record of the machine is damaged", machine: id });
		}
		// The first test version had no numbers of the visits, and other names for the files of the releases (#text).
		r.visits ??= { resumed: 0, started: 0 };
		const fault = (code: Code) => Object.assign(new Error(`machine ${id}: format ${r.format}`), { code, detail: `the record has the format ${r.format}`, machine: id });
		if (r.format !== FORMAT) throw fault("disk-unsupported");
		return r;
	}

	/** The record of a machine that setup makes. Null: there is none, or a power cut damaged it. Then nothing of the user is in the machine, and sweep() removes it. */
	async #setup(id: MachineId): Promise<MachineRecord | null> {
		try {
			const r = JSON.parse(await this.#read(id, SETUP) ?? "null") as MachineRecord | null;
			return r?.setup ? r : null;
		} catch (e) {
			if (e instanceof SyntaxError) return null;
			throw e;
		}
	}

	/** Write the record as it is. Only for this class and its tests: all others use change(). */
	async save(r: MachineRecord, create = false): Promise<void> {
		await this.#write(r.id, r.setup ? SETUP : RECORD, JSON.stringify(r), create);
	}

	/**
	 * One change of a record at a time, in all tabs, and only by the tab that has
	 * the machine. A tab that stood still while another one took the machine
	 * finds that out here. Nobody takes this lock by force, so a change that
	 * began goes to its end before the next owner reads the record.
	 */
	async #locked<T>(id: MachineId, work: () => Promise<T>): Promise<T> {
		const late = AbortSignal.timeout(CHANGE_MS);
		return navigator.locks.request(`record ${id}`, { signal: late }, async () => {
			if (!(await this.#mine(id))) throw new CodedError("state", "another tab has this machine");
			return work();
		}).catch((e) => {
			throw e === late.reason ? new CodedError("disk-in-use", "another tab stands still in the middle of a change") : e;
		}) as Promise<T>;
	}

	/** This tab has the lock of the machine: the record as it is now. Null: the machine is not there any more, or it is cut work. A setup that can go on is there. */
	enter(id: MachineId): Promise<MachineRecord | null> {
		return this.#locked(id, async () => {
			const r = await this.get(id);
			return r?.state === "ready" || r?.state === "making" && r.setup ? r : null;
		});
	}

	/** Change the record `r` that this tab has, and first write `file` beside it. Releases that the new record does not name go away. */
	change(r: MachineRecord, change: Partial<MachineRecord>, file?: { name: string; text: string }): Promise<MachineRecord> {
		return this.#locked(r.id, async () => {
			const now = await this.get(r.id);
			if (!now || now.state === "gone") throw new CodedError("state", "this machine is erased");
			// Another tab had the machine in the meantime, also if it is here again.
			if (now.release !== r.release) throw new CodedError("state", "the machine has another release now");
			if (file) await this.#write(r.id, file.name, file.text);
			const next = { ...now, ...change }, dir = await this.#dir(r.id), named = [next.release, next.previous].filter((d) => d !== null), have = new Set<string>();
			for await (const n of (dir as Listed).keys()) have.add(n);
			// The first test version had them under other names.
			for (const d of named) if (!have.has(releaseFile(d))) {
				const text = await this.#text(r.id, d);
				if (text) await this.#write(r.id, releaseFile(d), text);
			}
			await this.save(next);
			// The machine is ready, and from now on machine.json counts.
			if (!next.setup && have.has(SETUP)) await dir.removeEntry(SETUP).catch(() => {});
			for (const n of have) if ((n.startsWith("release-") || OLD_NAMES.includes(n)) && !named.some((d) => n === releaseFile(d))) await dir.removeEntry(n).catch(() => {});
			return next;
		});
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
			format: FORMAT, id, state: "making", created: now, used: now, mac: newMac(), parent: o.parent ?? null, system: o.system,
			release: await digestOf(new TextEncoder().encode(text)), previous: null, refused: null, memoryMiB: o.memoryMiB ?? null, diskGiB: o.diskGiB ?? null,
			...(o.name ? { name: o.name } : {}), ...(o.title ? { title: o.title } : {}), ...(o.setup ? { setup: o.setup } : {}), visits: { resumed: 0, started: 0 }, started: null,
		};
		// After an error the caller removes what it made, and that must never be another machine.
		if ((await this.#ids()).includes(id)) throw new CodedError("state", `machine ${id} is there`);
		// The record first: a directory without one belongs to nobody that this page knows.
		await this.save(r, true);
		await this.#write(id, releaseFile(r.release), text);
		return r;
	}

	/** The text of the release `d`. Null: the file is not there, or a power cut damaged it. */
	async #text(id: MachineId, d: Digest): Promise<string | null> {
		for (const n of [releaseFile(d), ...OLD_NAMES]) {
			const text = await this.#read(id, n);
			if (text && await digestOf(new TextEncoder().encode(text)) === d) return text;
		}
		return null;
	}

	async release(id: MachineId, which: Which = "release"): Promise<Release | null> {
		const d = (await this.get(id))?.[which], text = d ? await this.#text(id, d) : null;
		return text ? parseRelease(text) : null;
	}

	/**
	 * The release for the next start. A power cut can take the file of a new
	 * one: then the older one that worked comes back, and the new one can be
	 * tried again. `site` gets a release by its hash, if both are gone.
	 */
	async startWith(id: MachineId, site: (d: Digest) => Promise<Release>): Promise<{ record: MachineRecord; release: Release }> {
		const r = await this.get(id), now = await this.release(id);
		if (!r) throw new CodedError("machine-gone", id);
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
	 * the lock of the machine. `broken`: the user knows that nobody can read the
	 * record. Else such a machine stays. `setup`: only a machine that setup still
	 * makes. If its last write came first, the machine is ready, and it stays.
	 */
	async remove(id: MachineId, { broken = false, setup = false }: { broken?: boolean; setup?: boolean } = {}): Promise<void> {
		const top = await (await this.#root()).getDirectoryHandle(TOP, { create: true });
		try {
			const dir = await top.getDirectoryHandle(id) as Listed;
			await this.#locked(id, async () => {
				const now = await this.get(id).catch((e) => { if (!broken) throw e; return null; });
				// Only a machine that the user has, and a setup that could go on, need the mark. The others are cut work already, and a full drive takes no mark.
				if (setup && now?.state === "ready") throw new CodedError("state", "setup has ended, and the machine is ready");
				if (now?.state !== "ready" && !now?.setup) return;
				await this.save({ ...now, state: "gone" }).catch(async (e) => {
					// The drive is full. To take the record away needs no room, and an empty one says the same as "gone": sweep() goes on after a cut.
					if (now.setup) return dir.removeEntry(SETUP).then(() => this.#write(id, SETUP, "")).catch((x) => { if (!missing(x) && faultOf(x).code !== "disk-full") throw e; });
					// The saved memory makes the space: a machine can lose it and still start.
					await dir.removeEntry("ram", { recursive: true }).catch(() => { throw e; });
					await this.save({ ...now, state: "gone" });
				});
			});
			await this.onRemove(id);
			for await (const n of dir.keys()) if (n !== RECORD && n !== SETUP) await dir.removeEntry(n, { recursive: true });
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
			const r = await this.get(id).catch(() => undefined);
			return r?.state === "gone" || r?.state === "making" && !r.setup || r === null && await this.#read(id, SETUP) !== null;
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
				// Without its release nobody knows what the machine needs, and then nothing may go.
				if (r?.[which] && r.state !== "gone" && !m) throw new Error(`the ${which} of machine ${id} is missing`);
				for (const d of names(m)) out.add(d);
				if (r?.[which]) out.add(r[which]);
			}
		}
		return out;
	}
}
