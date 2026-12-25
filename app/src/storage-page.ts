// SPDX-License-Identifier: 0BSD
// The page side of the storage choices. Handles belong to a machine.
// The worker order also goes to the next worker after sleep.

import { newId } from "../../disk/src/machine.ts";
import { CodedError, faultOf } from "../../mem/src/codes.ts";
import type { About } from "./envelope.ts";
import { forChanges, type DriveUse } from "./limits.ts";
import type { MachineRecord, Machines } from "./machines.ts";
import { baseBytes, part, type Release } from "./release.ts";
import type { Session } from "./session.ts";
import { allowed, askFor, dropHandle, handleOf, keepHandle, type CopyApproval, type FolderChoice, type FolderOrder, type HandleName, type StorageCalls, type StorageChoice, type StorageNote, type StorageOrder } from "./storage.ts";

const MiB = 1048576;
type FileHandle = FileSystemFileHandle;
type DirHandle = FileSystemDirectoryHandle;

export interface Waiting {
	what: "base" | "copy" | `folder/${string}`;
	name: string;
	handle: FileHandle | DirHandle;
	write: boolean;
	id?: string;
}

export function folderName(wanted: string, others: FolderChoice[]): string {
	const base = wanted.replace(/[/\0,]/g, "_").replace(/^\.+$/, "_").trim() || "Folder", used = new Set(others.map((f) => f.name));
	for (let i = 1; ; i++) {
		const n = i === 1 ? base : `${base} ${i}`;
		if (!used.has(n)) return n;
	}
}

export function canFolders(release: Release, system: string): boolean {
	const s = release.systems[system];
	return !!s?.folders && s.abilities.includes("close-errors");
}

type Change = Partial<StorageChoice> | ((current: StorageChoice) => Partial<StorageChoice> | null);

export class StoragePage extends EventTarget {
	readonly #machines: Machines;
	readonly notes = new Map<string, StorageNote>();
	waiting: Waiting[] = [];
	session: Session | null = null;
	#order: StorageOrder | null = null;
	#trial: { id: string; file: FileHandle } | null = null;
	#writing = Promise.resolve();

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

	watch(s: Session): void {
		this.session = s;
		this.#order = null;
		this.waiting = [];
		if (this.#trial?.id !== s.record.id) this.#trial = null;
		this.notes.clear();
		s.addEventListener("storage", (e) => {
			if (this.session !== s) return;
			const n = (e as CustomEvent<StorageNote>).detail;
			if (n.what === "copy" && n.to !== this.choice.copy?.id) return;
			this.notes.set("id" in n ? `${n.what}/${n.id}` : n.what, n);
			if (n.what === "copy" && n.state === "done") {
				// A change of folder can already be waiting for the record.
				void this.#save((c) => c.copy?.id === n.to ? { copy: { ...c.copy, saved: n.saved } } : null, s)
					.catch((x) => this.#log(`copy: ${faultOf(x).detail}`));
			}
			this.dispatchEvent(new CustomEvent("note", { detail: n }));
		});
		s.addEventListener("state", (e) => {
			const trial = this.#trial, state = (e as CustomEvent<string>).detail;
			if (this.session !== s || !trial || trial.id !== s.record.id || trial.file !== this.#order?.base) return;
			if (state === "failed") {
				this.#trial = this.#order = null;
			} else if (state === "running" && s.machine) {
				this.#trial = null;
				// Get an answer for this file from the worker that is running.
				void this.setBase(s.record, trial.file).catch((x) => this.#log(`base: ${faultOf(x).detail}`));
			}
		});
	}

	#changed(): void {
		this.dispatchEvent(new Event("change"));
	}

	#save(change: Change, s = this.session!): Promise<void> {
		const p = this.#writing.then(async () => {
			if (this.session !== s) throw new CodedError("state", "the session ended");
			const current = s.record.storage ?? {}, patch = typeof change === "function" ? change(current) : change;
			if (!patch) return;
			await s.set({ storage: { ...current, ...patch } });
			if (this.session === s) this.#changed();
		});
		this.#writing = p.catch(() => {});
		return p;
	}

	async #ask<K extends keyof StorageCalls>(op: K, ...arg: StorageCalls[K]["arg"] extends undefined ? [] : [StorageCalls[K]["arg"]]): Promise<StorageCalls[K]["result"]> {
		const { machine, state } = this.session!;
		if (!machine) throw new CodedError("state", state);
		return machine.ask(op, arg[0]) as Promise<StorageCalls[K]["result"]>;
	}

	async order(r: MachineRecord, release: Release): Promise<StorageOrder> {
		const session = this.session, c = r.storage ?? {}, p = release.systems[r.system]!, waiting: Waiting[] = [];
		const get = async <T extends FileHandle | DirHandle>(what: Waiting["what"], name: string, write: boolean, key: HandleName = what as HandleName): Promise<T | null> => {
			const handle = await handleOf<T>(r.id, key);
			if (!handle || await allowed(handle, write)) return handle;
			waiting.push({ what, name, handle, write, ...(what === "copy" ? { id: c.copy!.id } : {}) });
			return null;
		};
		const trial = this.#trial?.id === r.id ? this.#trial.file : null, base = c.base ? trial ?? await get<FileHandle>("base", c.base.name, false) : null, copy = c.copy ? await get<DirHandle>("copy", c.copy.folder, true, `copy/${c.copy.id}`) : null;
		const folders: FolderOrder[] = [], supported = canFolders(release, r.system);
		// Saved memory needs the mount even when the worker cannot use its native folder.
		for (const f of p.folders ? c.folders ?? [] : []) {
			const dir = supported ? await get<DirHandle>(`folder/${f.id}`, f.name, !f.readOnly) : null;
			folders.push({ ...f, dir });
		}
		if (this.session !== session) throw new CodedError("state", "the session ended");
		this.waiting = waiting;
		if (c.copy && !copy && !waiting.some((w) => w.what === "copy")) this.notes.set("copy", { t: "storage", what: "copy", to: c.copy.id, state: "failed", saved: null, error: { name: "NotFoundError", message: "no handle" } });
		this.#changed();
		if (c.base && !base) throw new CodedError(waiting.some((w) => w.what === "base") ? "disk-ask" : "disk-away", c.base.name);
		return this.#order = {
			limit: c.driveMiB ? forChanges(c.driveMiB, { imageAll: baseBytes(release, p), memoryAll: (r.memoryMiB ?? p.memoryMiB) * MiB }) : null,
			diskBytes: (c.diskGiB ?? 0) * 2 ** 30, base, copy: copy && { id: c.copy!.id, dir: copy, about: this.about(r, release) }, folders, place: p.folders ?? null,
		};
	}

	about(r: MachineRecord, release: Release): About {
		const { image, layers } = release.systems[r.system]!;
		return { saved: Date.now(), machine: { id: r.id, created: r.created, memoryMiB: r.memoryMiB }, system: r.system, image, ...(layers?.length ? { layers } : {}), release: r.release };
	}

	async allow(): Promise<Waiting[]> {
		const s = this.session;
		for (const w of [...this.waiting]) {
			if (this.session !== s || !this.waiting.includes(w)) continue;
			if (!await askFor(w.handle, w.write) || this.session !== s || !this.waiting.includes(w)) continue;
			try {
				if (s?.machine) await this.#connect(w);
				this.waiting = this.waiting.filter((x) => x !== w);
			} catch (e) {
				this.#log(`${w.what}: ${faultOf(e).detail}`);
			}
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
		const order = this.#order!;
		await this.#ask("storage-folder", f);
		order.folders = [...order.folders.filter((x) => x.id !== f.id), f];
	}

	async #copyTo(id: string, dir: DirHandle | null, approval?: CopyApproval): Promise<void> {
		const copy = dir && { id, dir, about: this.about(this.record!, this.session!.release) };
		this.#order!.copy = copy;
		await this.#ask("storage-copy", copy && { ...copy, approval });
	}

	async use(): Promise<{ drive: DriveUse; live: number; diskGiB: number }> {
		const s = this.session!, r = s.record, stats = s.machine?.stats, u = await this.#ask("storage-use");
		return {
			drive: {
				changes: u.used, image: stats?.image?.storeBytes ?? 0, imageAll: baseBytes(s.release, s.system),
				memory: await this.#machines.bytesOf(r.id, "ram"), memoryAll: s.memoryMiB * MiB,
			},
			live: u.live, diskGiB: Math.round(u.diskBytes / 2 ** 30),
		};
	}

	async setLimit(driveMiB: number | null): Promise<void> {
		const s = this.session!, all = { imageAll: baseBytes(s.release, s.system), memoryAll: s.memoryMiB * MiB };
		await this.#save({ driveMiB });
		if (this.session !== s) return;
		this.#order!.limit = driveMiB === null ? null : forChanges(driveMiB, all);
		await this.#ask("storage-limit", this.#order!.limit);
	}

	setDisk(diskGiB: number): Promise<void> {
		return this.#save({ diskGiB });
	}

	async setBase(r: MachineRecord, file: FileHandle): Promise<void> {
		const s = this.session, machine = s?.machine, order = this.#order;
		if (!machine || !s) {
			this.#trial = { id: r.id, file };
			return;
		}
		if (r.id !== s.record.id || !order || !s.record.storage?.base) throw new CodedError("state", "another machine is running");
		await machine.ask("storage-base", file);
		if (s !== this.session || machine !== s.machine || order !== this.#order) return;
		await keepHandle(r.id, "base", file);
		if (s !== this.session || machine !== s.machine || order !== this.#order) return;
		order.base = file;
		await this.#save((c) => c.base ? { base: { ...c.base, name: file.name } } : null, s);
	}

	async tryBase(): Promise<void> {
		const s = this.session!, file = await handleOf<FileHandle>(s.record.id, "base");
		if (file && this.session === s) await this.#ask("storage-base", file);
	}

	withoutDamaged(): Promise<void> {
		return this.#ask("storage-base-without");
	}

	async saveOver(): Promise<boolean> {
		const s = this.session!, { base } = this.choice, file = await handleOf<FileHandle>(s.record.id, "base");
		if (!base || !file || !await askFor(file, true)) return false;
		if (this.session !== s) throw new CodedError("state", "the session ended");
		await s.work("storage-save-over", { file, about: this.about(s.record, s.release), whole: base.whole } satisfies StorageCalls["storage-save-over"]["arg"]);
		return true;
	}

	async addFolder(dir: DirHandle, readOnly: boolean): Promise<FolderChoice> {
		const s = this.session!, all = this.choice.folders ?? [], f: FolderChoice = { id: newId().slice(0, 12), name: folderName(dir.name, all), readOnly };
		await keepHandle(s.record.id, `folder/${f.id}`, dir);
		await this.#save((c) => ({ folders: [...c.folders ?? [], f] }), s);
		if (this.session === s) await this.#folderTo({ ...f, dir });
		return f;
	}

	async dropFolder(id: string): Promise<void> {
		const s = this.session!, order = this.#order!;
		this.waiting = this.waiting.filter((w) => w.what !== `folder/${id}`);
		await this.#ask("storage-folder-off", id);
		order.folders = order.folders.filter((f) => f.id !== id);
		await this.#save((c) => ({ folders: (c.folders ?? []).filter((f) => f.id !== id) }), s);
		await dropHandle(s.record.id, `folder/${id}`);
		if (this.session === s) this.notes.delete(`folder/${id}`);
	}

	async setCopy(dir: DirHandle): Promise<void> {
		const s = this.session!, id = newId().slice(0, 12), old = this.choice.copy;
		await keepHandle(s.record.id, `copy/${id}`, dir);
		await this.#save({ copy: { id, folder: dir.name, saved: null } }, s);
		if (s === this.session && this.choice.copy?.id === id) {
			this.waiting = this.waiting.filter((w) => w.what !== "copy" || w.id === id);
			this.notes.delete("copy");
			this.#changed();
			await this.#copyTo(id, dir);
		}
		if (old) await dropHandle(s.record.id, `copy/${old.id}`);
	}

	async replaceCopy(approval: CopyApproval): Promise<void> {
		const { copy } = this.#order!;
		if (copy?.id === approval.choice) await this.#copyTo(copy.id, copy.dir, approval);
	}

	async dropCopy(): Promise<void> {
		const s = this.session!, old = this.choice.copy;
		this.waiting = this.waiting.filter((w) => w.what !== "copy");
		await this.#copyTo("", null);
		await this.#save((c) => c.copy?.id === old?.id ? { copy: null } : null, s);
		if (old) await dropHandle(s.record.id, `copy/${old.id}`);
		if (this.session === s && !this.choice.copy) this.notes.delete("copy");
	}

	copyNow(): Promise<void> {
		return this.#ask("storage-copy-now");
	}

	unsaved(): Promise<string[]> {
		return this.#ask("storage-sync");
	}
}
