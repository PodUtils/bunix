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
// The files are beside the disks, in their storage bucket (disk/, place.ts). A machine is there when
// its record says "ready". One that setup makes has `setup` in its record: it is not there for the
// user yet, but nothing of it is lost (setup/state.ts). Any other directory is work that was cut, and
// it is removed.

import { newId, type DiskRef } from "../../disk/src/machine.ts";
import { CodedError, type Code } from "../../mem/src/codes.ts";
import type { Recipe } from "./setup/recipe.ts";
import type { SetupRecord } from "./setup/state.ts";
import type { StorageChoice } from "./storage.ts";
import { digestOf, isDigest, parseRelease, type Digest, type Release } from "./release.ts";

import { MAX_LAYERS, requiredLayers, sameList, selectionFor, validLayers, withSelection } from "../systems/layers.ts";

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
	/** Rebuild a local setup plan from the exact published release after a cut. */
	plan?: { digest: Digest; source: Digest; features: string[] };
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
	/** A Linux that the user brought (setup/own.ts): the id of its /etc/os-release, for the look. */
	own?: string;
	/** It works for the page for some minutes, and nobody sees it. A cut one goes at the next visit. */
	helper?: true;
	/** The programs that setup put in, by their ids in the release. The look of the page uses them. */
	features?: string[];
	/** A change of its programs that has begun and not ended (setup/change.ts). */
	change?: { add: string[]; remove: string[]; update?: boolean; moved?: boolean };
	/** The newer desktop that the page has offered in a notice, once. */
	desktopAsked?: string;
	/** What the user chose in setup: the same machine can be made again from it. */
	recipe?: Recipe;
	/** Where setup is. Not there: the machine is complete. */
	setup?: SetupRecord | null;
	/** Limits, the file that it runs from, its copy and its folders. */
	storage?: StorageChoice;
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
const TOP = "machines-2", RECORD = "machine.json", FORMAT = 1;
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
export interface Base {
	image: Digest;
	layers: Digest[];
}

export function baseText({ image, layers }: Base): string {
	if (!isDigest(image) || !validLayers(layers, image)) throw new CodedError("content-damaged", `a disk requires distinct layers, at most ${MAX_LAYERS}`);
	return layers.length ? JSON.stringify({ bunix: 2, image, layers }) : imageText(image);
}

export function baseOf(text: string): Base | null {
	try {
		const o = JSON.parse(text);
		if (!isDigest(o.image)) return null;
		if (o.bunix === 1 && o.layers === undefined) return { image: o.image, layers: [] };
		if (o.bunix === 2 && validLayers(o.layers, o.image) && o.layers.length) return { image: o.image, layers: o.layers };
	} catch {
		return null;
	}
	return null;
}

export function imageOf(text: string): Digest | null {
	const base = baseOf(text);
	return base && !base.layers.length ? base.image : null;
}

export const sameBase = (a: Base, b: Base): boolean => a.image === b.image && sameList(a.layers, b.layers);

/** The last change of a setup: the machine is ready, it keeps the names of its features and what the user wanted, and the setup leaves the record. All at once. */
export const setupEnd = (r: MachineRecord, now: number): Partial<MachineRecord> => ({ state: "ready", setup: undefined, used: now, visits: { resumed: 0, started: 0 }, ...(r.setup ? { features: Object.keys(r.setup.done), recipe: r.setup.recipe } : {}) });

/** The names of all parts of a release, and of the places of their chunks. */
export const names = (r: Release | null): Digest[] => Object.entries(r?.parts ?? {}).flatMap(([d, p]) => (p.tree ? [d, p.tree] : [d]));
/** What the page needs of a release for the next machine. A layer stays only while a machine has it, and a package only until it is installed: nobody knows which one the user picks next. */
export const usual = (r: Release): Digest[] => names({ ...r, parts: Object.fromEntries(Object.entries(r.parts).filter(([, p]) => !["layer", "package"].includes(p.role))) });

const missing = (e: unknown) => (e as Error)?.name === "NotFoundError";

/** The user can open it: it is ready, or its setup can go on. The others are cut work. */
export const opens = (r: MachineRecord): boolean => r.state === "ready" || r.state === "making" && !!r.setup && !r.helper;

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

	/**
	 * Null: there is no such file. Any other failure is a failure, not an empty browser. Another tab can put a new file in its place between
	 * the look and the read. Then the browser says "not found" or "not readable", and the new file is there at the next look.
	 */
	async #read(id: MachineId, name: string): Promise<string | null> {
		for (let tries = 1; ; tries++) {
			let file: FileSystemFileHandle;
			try {
				file = await (await this.#dir(id)).getFileHandle(name);
			} catch (e) {
				if (missing(e)) return null;
				throw e;
			}
			try {
				return await (await file.getFile()).text();
			} catch (e) {
				if (tries > 20 || !missing(e) && (e as Error).name !== "NotReadableError") throw e;
				await new Promise((next) => setTimeout(next, tries * 2));
			}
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
		if (text === null) return null;
		// A power cut can leave an empty file. Its disk is still there, so this is no cut work that anybody may remove.
		if (!text) throw Object.assign(new Error(`machine ${id}: an empty record`), { code: "disk-damaged", detail: "the record of the machine is empty", machine: id });
		let r: MachineRecord;
		try {
			r = JSON.parse(text) as MachineRecord;
		} catch {
			throw Object.assign(new Error(`machine ${id}: a damaged record`), { code: "disk-damaged", detail: "the record of the machine is damaged", machine: id });
		}
		const fault = (code: Code) => Object.assign(new Error(`machine ${id}: format ${r.format}`), { code, detail: `the record has the format ${r.format}`, machine: id });
		if (r.format !== FORMAT) throw fault("disk-unsupported");
		return r;
	}

	/** Write the record as it is. Only for this class and its tests: all others use change(). */
	async save(r: MachineRecord, create = false): Promise<void> {
		await this.#write(r.id, RECORD, JSON.stringify(r), create);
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
			return r && opens(r) ? r : null;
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
			await this.save(next);
			for (const n of have) if (n.startsWith("release-") && !named.some((d) => n === releaseFile(d))) await dir.removeEntry(n).catch(() => {});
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

	/** The machines that are ready, and those whose setup can go on, from one look: a setup that ends meanwhile is in one of them. */
	async both(bad: (id: MachineId, e: unknown) => void = () => {}): Promise<{ ready: MachineRecord[]; cut: MachineRecord[] }> {
		const all = await this.#all(bad);
		return { ready: all.filter((r) => r.state === "ready"), cut: all.filter((r) => r.state !== "ready" && opens(r)) };
	}
	async list(bad?: (id: MachineId, e: unknown) => void): Promise<MachineRecord[]> {
		return (await this.both(bad)).ready;
	}
	async unfinished(): Promise<MachineRecord[]> {
		return (await this.both()).cut;
	}

	/** A new machine, which is there for the user only after made(). */
	async create(o: { id?: MachineId; release: Release; system: string; parent?: MachineRecord["parent"]; memoryMiB?: number | null } & Pick<MachineRecord, "diskGiB" | "name" | "title" | "setup" | "own" | "helper">): Promise<MachineRecord> {
		const system = o.release.systems[o.system]!, features = o.setup?.recipe.features ?? [];
		const selected = selectionFor(system, features);
		if (!selected && requiredLayers(system, features).length) throw new CodedError("content-missing", "these programs need layers that were not built together");
		const plan = withSelection(o.release, o.system, selected, features);
		const id = o.id ?? newId(), text = JSON.stringify(plan), now = this.#now();
		const digest = await digestOf(new TextEncoder().encode(text));
		const r: MachineRecord = {
			format: FORMAT, id, state: "making", created: now, used: now, mac: newMac(), parent: o.parent ?? null, system: o.system,
			release: digest, ...(plan !== o.release ? { plan: { digest, source: await digestOf(new TextEncoder().encode(JSON.stringify(o.release))), features: [...features] } } : {}), previous: null, refused: null, memoryMiB: o.memoryMiB ?? null, diskGiB: o.diskGiB ?? null,
			...(o.name ? { name: o.name } : {}), ...(o.title ? { title: o.title } : {}), ...(o.setup ? { setup: o.setup } : {}), ...(o.own ? { own: o.own } : {}), ...(o.helper ? { helper: o.helper } : {}), visits: { resumed: 0, started: 0 }, started: null,
		};
		// After an error the caller removes what it made, and that must never be another machine.
		if ((await this.#ids()).includes(id)) throw new CodedError("state", `machine ${id} is there`);
		// The record first: a directory without one belongs to nobody that this page knows.
		await this.save(r, true);
		await this.#write(id, releaseFile(r.release), text);
		return r;
	}

	/** Another plan for a machine whose disk is not made yet. One write of the record changes both. */
	async replan(r: MachineRecord, source: Release, features: string[], x: Pick<Partial<MachineRecord>, "name" | "memoryMiB" | "setup">): Promise<MachineRecord> {
		const p = source.systems[r.system]!, selected = selectionFor(p, features);
		if (r.state !== "making" || !selected && requiredLayers(p, features).length) throw new CodedError("state", "this machine keeps its plan");
		const text = JSON.stringify(withSelection(source, r.system, selected, features)), hash = (t: string) => digestOf(new TextEncoder().encode(t)), release = await hash(text);
		return this.change(r, { ...x, release, plan: { digest: release, source: await hash(JSON.stringify(source)), features: [...features] } }, { name: releaseFile(release), text });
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
	async startWith(id: MachineId, site: (d: Digest) => Promise<Release>): Promise<{ record: MachineRecord; release: Release }> {
		const r = await this.get(id), now = await this.release(id);
		if (!r) throw new CodedError("machine-gone", id);
		if (now) return { record: r, release: now };
		const old = await this.release(r.id, "previous");
		if (old) return { record: (await this.goBack(r, null))!, release: old };
		const plan = r.plan?.digest === r.release ? r.plan : null;
		const source = await site(plan?.source ?? r.release);
		const release = plan ? withSelection(source, r.system, selectionFor(source.systems[r.system]!, plan.features), plan.features) : source;
		const text = JSON.stringify(release);
		if (await digestOf(new TextEncoder().encode(text)) !== r.release) throw new CodedError("content-damaged", "the recovered release differs from the machine record");
		// The clean-up of the content looks here for what the machine needs.
		return { record: await this.change(r, {}, { name: releaseFile(r.release), text }), release };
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
	async made(r: MachineRecord, fields: Partial<Pick<MachineRecord, "storage" | "memoryMiB" | "parent">> = {}, fit?: { release: Release; system: string }): Promise<MachineRecord> {
		const ready = { ...fields, state: r.setup ? "making" as const : "ready" as const, used: this.#now() };
		if (!fit) return this.change(r, ready);
		const text = JSON.stringify(fit.release), release = await digestOf(new TextEncoder().encode(text));
		return this.change(r, { ...ready, release, system: fit.system }, { name: releaseFile(release), text });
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

	async bytesOf(id: MachineId, dir: string): Promise<number> {
		let n = 0;
		try {
			const folder = await (await this.#dir(id)).getDirectoryHandle(dir);
			for await (const h of (folder as unknown as { values(): AsyncIterable<FileSystemHandle> }).values()) {
				if (h.kind === "file") n += (await (h as FileSystemFileHandle).getFile()).size;
			}
		} catch (e) {
			if (!missing(e)) throw e;
		}
		return n;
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
					// The drive is full. The saved memory makes the space: a machine can lose it and still start.
					const ram = await dir.removeEntry("ram", { recursive: true }).then(() => true, () => false);
					// A setup can be without it yet, but it gets the file of its release from the site again.
					if (now.setup) await dir.removeEntry(releaseFile(now.release)).catch(() => {});
					else if (!ram) throw e;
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
			return r?.state === "gone" || r?.state === "making" && (!r.setup || !!r.helper);
		};
		for (const id of await this.#ids()) if (await cut(id)) await free(id, async () => {
			if (await cut(id)) await this.remove(id);
		}).catch((e) => bad(id, e));
	}

	/** Linux ended, and its saved memory goes: a save of its last moments would end again at the next start. The worker that just ended gives its files back some time later. */
	dropMemory(id: MachineId): Promise<void> {
		return this.#locked(id, async () => {
			for (let tries = 1; ; tries++) {
				try {
					return await (await this.#dir(id)).removeEntry("ram", { recursive: true });
				} catch (e) {
					if (missing(e)) return;
					if (tries > 100) throw e;
					await new Promise((next) => setTimeout(next, 20));
				}
			}
		});
	}

	/** The names of all content that the machines need, also those that another tab makes now. An error: nobody knows, so nothing can go. */
	async needs(): Promise<Set<Digest>> {
		const out = new Set<Digest>();
		for (const id of await this.#ids()) {
			const r = await this.get(id);
			if (r?.plan && (r.release === r.plan.digest || r.previous === r.plan.digest)) out.add(r.plan.source);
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
