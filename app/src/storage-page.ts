// SPDX-License-Identifier: 0BSD
// The page side of the storage choices: it makes the order for the worker of
// the kernel from the record of the machine and the kept handles, asks for
// permissions, and keeps the choices in the record. The dialogs are in
// storage-ui.ts.

import { newId } from "../../disk/src/machine.ts";
import { CodedError, faultOf } from "../../mem/src/codes.ts";
import type { About } from "./envelope.ts";
import { forChanges, type DriveUse } from "./limits.ts";
import type { MachineRecord, Machines } from "./machines.ts";
import { part, type Release } from "./release.ts";
import type { Session } from "./session.ts";
import { allowed, askFor, dropHandle, handleOf, keepHandle, type FolderChoice, type FolderOrder, type HandleName, type StorageCalls, type StorageChoice, type StorageNote, type StorageOrder } from "./storage.ts";

const MiB = 1048576;
type FileHandle = FileSystemFileHandle;
type DirHandle = FileSystemDirectoryHandle;

/** Something that waits for a click of the user, because the browser asks for a permission only then. */
export interface Waiting {
	what: "base" | "copy" | `folder/${string}`;
	name: string;
	handle: FileHandle | DirHandle;
	write: boolean;
	/** Of the choice of a folder for the copy. */
	id?: string;
}

/** Another machine, or nobody, has this name in Linux. */
export function folderName(wanted: string, others: FolderChoice[]): string {
	const base = wanted.replace(/[/\0,]/g, "_").replace(/^\.+$/, "_").trim() || "Folder", used = new Set(others.map((f) => f.name));
	for (let i = 1; ; i++) {
		const n = i === 1 ? base : `${base} ${i}`;
		if (!used.has(n)) return n;
	}
}

/** Whether folders of the PC are safe in this system. If not: its image has no place for them, or its kernel is too old. */
export function canFolders(release: Release, system: string): boolean {
	const s = release.systems[system];
	return !!s?.folders && s.abilities.includes("close-errors");
}

export class StoragePage extends EventTarget {
	readonly #machines: Machines;
	/** The newest word of the worker about each thing. */
	readonly notes = new Map<string, StorageNote>();
	/** What Linux needs and the browser does not allow yet. */
	waiting: Waiting[] = [];
	session: Session | null = null;
	/**
	 * What the workers of this session get. A sleep or a compaction starts a
	 * new worker, so each change while Linux runs goes in here too.
	 */
	#order: StorageOrder | null = null;
	/** The user says that the machine runs from this file now. It is kept only after the worker has compared it. */
	#trial: { id: string; file: FileHandle } | null = null;

	constructor(machines: Machines) {
		super();
		this.#machines = machines;
	}

	get record(): MachineRecord | null {
		return this.session?.record ?? null;
	}
	get choice(): StorageChoice {
		return this.record?.storage ?? {};
	}

	/** Listen to a session. Call it once for each. */
	watch(s: Session): void {
		this.session = s;
		this.notes.clear();
		s.addEventListener("storage", (e) => {
			if (this.session !== s) return;
			const n = (e as CustomEvent<StorageNote>).detail;
			// The user picked another folder since then.
			if (n.what === "copy" && n.to !== this.choice.copy?.id) return;
			this.notes.set("id" in n ? `${n.what}/${n.id}` : n.what, n);
			if (n.what === "copy" && n.state === "done" && this.choice.copy) void this.#save({ copy: { ...this.choice.copy, saved: n.saved } });
			this.dispatchEvent(new CustomEvent("note", { detail: n }));
		});
		s.addEventListener("state", (e) => {
			const file = this.#trial && this.#order?.base, state = (e as CustomEvent<string>).detail;
			// Not "gone": the start with the new file ends the session before it.
			if (this.session !== s || !file || !["running", "failed"].includes(state)) return;
			this.#trial = null;
			if (state === "running") void this.#accept(file).catch((x) => this.#log(`base: ${faultOf(x).detail}`));
		});
	}

	#changed(): void {
		this.dispatchEvent(new Event("change"));
	}

	async #save(change: Partial<StorageChoice>): Promise<void> {
		const s = this.session!;
		await s.set({ storage: { ...s.record.storage, ...change } });
		this.#changed();
	}

	async #ask<K extends keyof StorageCalls>(op: K, ...arg: StorageCalls[K]["arg"] extends undefined ? [] : [StorageCalls[K]["arg"]]): Promise<StorageCalls[K]["result"]> {
		const { machine, state } = this.session!;
		if (!machine) throw new CodedError("state", state);
		return machine.ask(op, arg[0]) as Promise<StorageCalls[K]["result"]>;
	}

	// --- the start ----------------------------------------------------------------------

	/**
	 * The order for the worker at a start. A folder without its permission is
	 * in it without its handle. Without the file of the base there is nothing
	 * to start: "disk-ask" needs a click of the user, "disk-away" the file.
	 */
	async order(r: MachineRecord, release: Release): Promise<StorageOrder> {
		const c = r.storage ?? {}, p = release.systems[r.system]!, waiting: Waiting[] = [];
		const get = async <T extends FileHandle | DirHandle>(what: Waiting["what"], name: string, write: boolean, key: HandleName = what as HandleName): Promise<T | null> => {
			const handle = await handleOf<T>(r.id, key);
			if (!handle || await allowed(handle, write)) return handle;
			waiting.push({ what, name, handle, write, ...(what === "copy" ? { id: c.copy!.id } : {}) });
			return null;
		};
		const trial = this.#trial?.id === r.id ? this.#trial.file : null, base = c.base ? trial ?? await get<FileHandle>("base", c.base.name, false) : null, copy = c.copy ? await get<DirHandle>("copy", c.copy.folder, true, `copy/${c.copy.id}`) : null;
		const folders = [];
		for (const f of canFolders(release, r.system) ? c.folders ?? [] : []) folders.push({ ...f, dir: await get<DirHandle>(`folder/${f.id}`, f.name, !f.readOnly) });
		this.waiting = waiting;
		// The browser does not know the folder any more.
		if (c.copy && !copy && !waiting.some((w) => w.what === "copy")) this.notes.set("copy", { t: "storage", what: "copy", to: c.copy.id, state: "failed", saved: null, error: { name: "NotFoundError", message: "no handle" } });
		this.#changed();
		if (c.base && !base) throw new CodedError(waiting.some((w) => w.what === "base") ? "disk-ask" : "disk-away", c.base.name);
		return this.#order = {
			limit: c.driveMiB ? forChanges(c.driveMiB, { imageAll: part(release, p.image).bytes, memoryAll: (r.memoryMiB ?? p.memoryMiB) * MiB }) : null,
			diskBytes: (c.diskGiB ?? 0) * 2 ** 30, base, copy: copy && { id: c.copy!.id, dir: copy, about: this.about(r, release) }, folders, place: p.folders ?? null,
		};
	}

	/** What a copy says about its machine. */
	about(r: MachineRecord, release: Release): About {
		return { saved: Date.now(), machine: { id: r.id, created: r.created, memoryMiB: r.memoryMiB }, system: r.system, image: release.systems[r.system]!.image, release: r.release };
	}

	/** After a click: ask for all that waits, and connect it. The result is what still waits. */
	async allow(): Promise<Waiting[]> {
		for (const w of [...this.waiting]) {
			// The browser permits one question for each click, and it gives a folder that has "every visit" at once.
			if (!await askFor(w.handle, w.write)) continue;
			this.waiting = this.waiting.filter((x) => x !== w);
			if (this.session?.machine) await this.#connect(w).catch((e) => this.#log(`${w.what}: ${faultOf(e).detail}`));
		}
		this.#changed();
		return this.waiting;
	}

	#log(line: string): void {
		this.dispatchEvent(new CustomEvent("log", { detail: line }));
	}

	async #connect(w: Waiting): Promise<void> {
		if (w.what === "base") return this.#ask("storage-base", w.handle as FileHandle);
		if (w.what === "copy") return w.id === this.choice.copy?.id ? this.#copyTo(w.id!, w.handle as DirHandle) : undefined;
		const f = this.choice.folders?.find((x) => `folder/${x.id}` === w.what);
		if (f) await this.#folderTo({ ...f, dir: w.handle as DirHandle });
	}

	async #folderTo(f: FolderOrder): Promise<void> {
		await this.#ask("storage-folder", f);
		this.#order!.folders = [...this.#order!.folders.filter((x) => x.id !== f.id), f];
	}

	/** `replace`: a yes for one time. So it is not in the order for later workers. */
	async #copyTo(id: string, dir: DirHandle | null, replace?: string): Promise<void> {
		const copy = dir && { id, dir, about: this.about(this.record!, this.session!.release) };
		this.#order!.copy = copy;
		await this.#ask("storage-copy", copy && { ...copy, replace });
	}

	// --- limits ----------------------------------------------------------------------------

	/** The bytes on the drive of this PC now. */
	async use(): Promise<{ drive: DriveUse; live: number; diskGiB: number }> {
		const s = this.session!, r = s.record, image = part(s.release, s.system.image), stats = s.machine?.stats, u = await this.#ask("storage-use");
		return {
			drive: {
				changes: u.used, image: stats?.image?.storeBytes ?? 0, imageAll: image.bytes,
				memory: await this.#machines.bytesOf(r.id, "ram"), memoryAll: s.memoryMiB * MiB,
			},
			live: u.live, diskGiB: Math.round(u.diskBytes / 2 ** 30),
		};
	}

	/** Null: no limit. It counts at once. */
	async setLimit(driveMiB: number | null): Promise<void> {
		const s = this.session!, all = { imageAll: part(s.release, s.system.image).bytes, memoryAll: s.memoryMiB * MiB };
		await this.#save({ driveMiB });
		this.#order!.limit = driveMiB === null ? null : forChanges(driveMiB, all);
		await this.#ask("storage-limit", this.#order!.limit);
	}

	/** The size of the disk that Linux sees. It counts from the next restart. */
	setDisk(diskGiB: number): Promise<void> {
		return this.#save({ diskGiB });
	}

	// --- the file that the machine runs from -----------------------------------------------------

	/** The user picked the file at its new place. It is compared at the start, or now if Linux waits for it, and only then it counts. */
	async setBase(r: MachineRecord, file: FileHandle): Promise<void> {
		if (!this.session?.machine) return void (this.#trial = { id: r.id, file });
		await this.#ask("storage-base", file);
		await this.#accept(file);
	}

	/** The worker has compared the file: it is the one. */
	async #accept(file: FileHandle): Promise<void> {
		await keepHandle(this.record!.id, "base", file);
		this.#order!.base = file;
		await this.#save({ base: { ...this.choice.base!, name: file.name } });
	}

	/** Look at the file again: the user has put a good one there. */
	async tryBase(): Promise<void> {
		const file = await handleOf<FileHandle>(this.record!.id, "base");
		if (file) await this.#ask("storage-base", file);
	}

	/** Go on, and programs get an error for the damaged parts. */
	withoutDamaged(): Promise<void> {
		return this.#ask("storage-base-without");
	}

	/** Put all of the machine into the file that it runs from. After it, the browser has no changes. */
	async saveOver(): Promise<boolean> {
		const s = this.session!, { base } = this.choice, file = await handleOf<FileHandle>(s.record.id, "base");
		if (!base || !file || !await askFor(file, true)) return false;
		await s.work("storage-save-over", { file, about: this.about(s.record, s.release), whole: base.whole } satisfies StorageCalls["storage-save-over"]["arg"]);
		return true;
	}

	// --- folders ------------------------------------------------------------------------------

	async addFolder(dir: DirHandle, readOnly: boolean): Promise<FolderChoice> {
		const all = this.choice.folders ?? [], f: FolderChoice = { id: newId().slice(0, 12), name: folderName(dir.name, all), readOnly };
		await keepHandle(this.record!.id, `folder/${f.id}`, dir);
		await this.#save({ folders: [...all, f] });
		await this.#folderTo({ ...f, dir });
		return f;
	}

	/** Linux does not see the folder any more. The files on the PC stay. */
	async dropFolder(id: string): Promise<void> {
		this.waiting = this.waiting.filter((w) => w.what !== `folder/${id}`);
		await this.#ask("storage-folder-off", id);
		this.#order!.folders = this.#order!.folders.filter((f) => f.id !== id);
		await this.#save({ folders: (this.choice.folders ?? []).filter((f) => f.id !== id) });
		await dropHandle(this.record!.id, `folder/${id}`);
		this.notes.delete(`folder/${id}`);
	}

	// --- the copy -------------------------------------------------------------------------------

	async setCopy(dir: DirHandle): Promise<void> {
		const id = newId().slice(0, 12);
		// The folder before waits for nothing any more.
		this.waiting = this.waiting.filter((w) => w.what !== "copy");
		// The handle first, under its own name: a tab that ends between the two steps still has the folder before.
		const old = this.choice.copy;
		await keepHandle(this.record!.id, `copy/${id}`, dir);
		await this.#save({ copy: { id, folder: dir.name, saved: null } });
		if (old) await dropHandle(this.record!.id, `copy/${old.id}`);
		this.notes.delete("copy");
		await this.#copyTo(id, dir);
	}

	/** The user says yes: the copy of this other disk in the folder can go. */
	async replaceCopy(disk: string): Promise<void> {
		const { copy } = this.#order!;
		if (copy) await this.#copyTo(copy.id, copy.dir, disk);
	}

	/** Make no more copies. The one in the folder stays. */
	async dropCopy(): Promise<void> {
		this.waiting = this.waiting.filter((w) => w.what !== "copy");
		const old = this.choice.copy;
		await this.#copyTo("", null);
		await this.#save({ copy: null });
		if (old) await dropHandle(this.record!.id, `copy/${old.id}`);
		this.notes.delete("copy");
	}

	copyNow(): Promise<void> {
		return this.#ask("storage-copy-now");
	}

	/** Files that Linux wrote and that are not on the PC yet, or could not be saved. */
	unsaved(): Promise<string[]> {
		return this.#ask("storage-sync");
	}
}
