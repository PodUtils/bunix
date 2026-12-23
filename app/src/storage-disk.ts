// SPDX-License-Identifier: 0BSD
// The storage choices of the user in the worker of the kernel (storage.ts):
// the limit for the disk, the file that the machine runs from, the copy in a
// folder, and the folders of the PC. disks.ts makes one of these for a
// machine that has choices, and gives it the calls of the page that start
// with "storage-".

import { SegDevice, type GuestDisk } from "../../disk/src/device.ts";
import type { SegDisk } from "../../disk/src/disk.ts";
import { OtherCopyError, updateCopy, type Known } from "../../disk/src/folder-copy.ts";
import { openDisk, type DiskSpec, type OpenOptions } from "../../disk/src/home.ts";
import type { Home } from "../../disk/src/backend.ts";
import type { DiskEvent } from "../../disk/src/keeper.ts";
import { LayerDisk } from "../../disk/src/layer.ts";
import { Limit, roomOf } from "../../disk/src/limit.ts";
import { sizeOf } from "../../disk/src/views.ts";
import { codeOf, CodedError } from "../../mem/src/codes.ts";
import { storageRoot } from "../../mem/src/files.ts";
import type { HostDisk, Vm } from "../../mem/src/vm.ts";
import { BUCKET } from "./content.ts";
import { CopyKeeper } from "./copy-keeper.ts";
import { GuestSpace } from "./guest-space.ts";
import { openBase, writeOver } from "./in-place.ts";
import { PcFolder, type FolderState } from "./pc-fs.ts";
import type { CopyOrder, FolderOrder, StorageCalls, StorageNote, StorageOrder, StorageUse } from "./storage.ts";
import { copyFolder, userDir } from "./user-files.ts";

/** Between two looks for a file that is away. */
const LOOK_MS = 2000;
/** The longest time that a copy keeps the machine in this worker. */
const BUSY_MS = 15 * 60_000;

/** What a saved machine knows about its folders, by their ids. */
interface Saved {
	folders: Record<string, FolderState>;
}

type Note = StorageNote extends infer N ? N extends StorageNote ? Omit<N, "t"> : never : never;
const plain = (e: unknown) => ({ name: (e as Error)?.name ?? "Error", message: (e as Error)?.message ?? String(e) });

/** The disk of the machine, and what it tells about the work of the guest. */
export class StoredDisk<D extends GuestDisk = GuestDisk> extends SegDevice<D> implements HostDisk {
	/** Writes and discards so far. */
	changes = 0;
	onMoved: (bytes: number) => void = () => {};

	get storedBytes(): number {
		return this.disk.info().storedBytes!;
	}

	override write(off: number, views: Uint8Array[]) {
		this.changes++;
		this.onMoved(sizeOf(views));
		return super.write(off, views);
	}

	override discard(off: number, len: number) {
		this.changes++;
		this.onMoved(len);
		return super.discard(off, len);
	}
}

export class MachineStorage {
	/** Progress of a save over the file of the base. */
	onSaving: (done: number, all: number) => void = () => {};
	readonly #o: StorageOrder;
	readonly #machine: string;
	readonly #say: (n: Note) => void;
	readonly #limit: Limit;
	readonly #folders = new Map<string, { o: FolderOrder; fs: PcFolder }>();
	#disk: SegDisk | LayerDisk | null = null;
	#device: StoredDisk | null = null;
	#vm: Vm | null = null;
	/** The drive of the PC is full: the guest gets no new blocks, whatever the limit is. */
	#hostFull = false;
	#space = new GuestSpace({ room: () => this.#room(), tell: (n) => this.#tellGuest(n), onState: (state) => this.#say({ what: "limit", state }) });
	#copy: CopyKeeper | null = null;
	#copyEnds = new AbortController();
	#timer: ReturnType<typeof setInterval> | null = null;
	#ended = false;

	constructor(machine: string, o: StorageOrder, say: (n: StorageNote) => void) {
		this.#machine = machine;
		this.#o = o;
		this.#say = (n) => say({ t: "storage", ...n } as StorageNote);
		this.#limit = new Limit(o.limit ?? Infinity);
		for (const f of o.folders) this.#folder(f);
	}

	// --- the disk ------------------------------------------------------------------------

	/** Open the disk of the machine, with its limit, and on its file if it runs from one. */
	async open(home: Home, spec: DiskSpec, { onEvent, ...o }: OpenOptions): Promise<SegDisk | LayerDisk> {
		const files = this.#limit.home(home), opts: OpenOptions = { ...o, onEvent: (e) => { if (!this.#ownEvent(e)) onEvent?.(e); } }, size = Math.max(spec.size, this.#o.diskBytes);
		// The count of files that nobody opened takes a moment on a large disk. The start does not wait for it.
		void this.#limit.count(home).catch(() => {});
		if (!this.#o.base) return this.#disk = (await openDisk(files, { ...spec, size }, opts)).disk;
		const { disk } = await LayerDisk.open(files, { ...spec, size }, await openBase(this.#o.base), { ...opts, onLost: (e) => this.#lost(e) });
		return this.#disk = disk;
	}

	/** The device for the kernel. `onEnd` runs when it closes. */
	device(onEnd: () => void): StoredDisk {
		const d = this.#device = new StoredDisk(this.#disk!, () => {
			this.#ended = true;
			if (this.#timer) clearInterval(this.#timer);
			this.#copyEnds.abort();
			onEnd();
		});
		d.onMoved = (n) => this.#space.moved(n);
		if (this.#o.copy) this.#setCopy(this.#o.copy);
		return d;
	}

	/** The reads of Linux wait now. Look for the file until it is there again: the user has nothing to click. */
	#lost(e: Error): void {
		let state = "";
		// To look again does not help: the user puts a good file there, or goes on without the part.
		if (e.name === "CorruptDiskError") return this.#say({ what: "base", state: "damaged", why: e.message });
		const say = (s: "lost" | "changed", why: string) => { if (s !== state) this.#say({ what: "base", state: state = s, why }); };
		say("lost", e.message);
		const look = async () => {
			const d = this.#disk as LayerDisk;
			// A save that replaces the file has its own end.
			if (this.#ended || !d.lost) return;
			try {
				await d.attach(await openBase(this.#o.base!));
				this.#say({ what: "base", state: "ok" });
			} catch (x) {
				say(codeOf(x) === "disk-changed" ? "changed" : "lost", (x as Error).message);
				setTimeout(look, LOOK_MS);
			}
		};
		setTimeout(look, LOOK_MS);
	}

	get #top(): SegDisk {
		const d = this.#disk!;
		return "top" in d ? d.top : d;
	}

	/** An event that comes from the limit of the user, and not from the drive of the PC. */
	#ownEvent(e: DiskEvent): boolean {
		if (e.type !== "space") return false;
		const own = this.#limit.bytes !== Infinity && this.#limit.used + 2 * this.#top.store.segBytes > this.#limit.bytes;
		if (!own || e.state === "ok") {
			this.#hostFull = !own && e.state !== "ok";
			void this.#space.look();
		}
		if (own && e.state === "stalled") this.#say({ what: "limit", state: "reached" });
		return own;
	}

	#room(): number {
		return this.#hostFull ? 0 : roomOf(this.#top, this.#limit.bytes);
	}

	async #tellGuest(bytes: number): Promise<boolean> {
		const vm = this.#vm, agent = vm?.agent;
		if (!agent || vm!.frozen) return false;
		try {
			await agent.ask(`f ${Math.floor(bytes)}`);
			return true;
		} catch (e) {
			// A guest that cannot do it says the same at each try.
			if (codeOf(e) !== "guest-refused") return false;
			this.#say({ what: "limit", state: "refused" });
			return true;
		}
	}


	#setLimit(bytes: number | null): void {
		this.#limit.bytes = bytes ?? Infinity;
		this.#space.again();
		void this.#space.look();
		this.#top.retry();
	}

	async #use(): Promise<StorageUse> {
		const { segs } = this.#top.store, room = this.#room();
		let live = 0;
		for (let i = 0; i < segs.count; i++) if (segs.live[i]) live += segs.used[i]! - segs.garbage(i);
		return { used: this.#limit.used, live, room: room === Infinity ? null : room, diskBytes: this.#disk!.size };
	}

	// --- the kernel -----------------------------------------------------------------------

	/** Options for the kernel. A saved machine needs its folders at the restore; a new boot gets them when it can answer. */
	options(cmdline: string, restored: boolean, saved?: unknown): { cmdline: string; mounts?: Record<string, { fs: PcFolder; readOnly: boolean; inodes: "path"; requestTimeout: number }> } {
		const room = this.#room(), known = (saved as Saved | undefined)?.folders ?? {};
		if (restored) for (const [id, f] of this.#folders) if (known[id]) f.fs.restore(known[id]);
		return {
			// The limit is there before the first program runs.
			cmdline: room === Infinity ? cmdline : `${cmdline} bunix.free=${room}`,
			...(restored && this.#folders.size ? { mounts: Object.fromEntries([...this.#folders.values()].map((f) => [this.#path(f.o), { fs: f.fs, ...this.#mount(f.o) }])) } : {}),
		};
	}

	started(vm: Vm, restored: boolean): void {
		this.#vm = vm;
		vm.onParked = () => this.parked();
		this.#space.again();
		for (const f of this.#folders.values()) f.fs.started();
		this.#timer = setInterval(() => {
			void this.#space.look();
			this.#copy?.look();
		}, 1000);
		if (!restored) for (const { o } of this.#folders.values()) void this.#mountLater(o);
	}

	/**
	 * The guest stands still for a save, and this worker can end after it: the
	 * PC must have all that Linux wrote. What cannot be saved is marked, and
	 * the page says it; that is no reason to lose the machine too. The result
	 * goes into the saved machine (options()).
	 */
	async parked(): Promise<Saved> {
		const all = [...this.#folders];
		await Promise.allSettled(all.map(([, f]) => f.fs.sync()));
		return { folders: Object.fromEntries(all.map(([id, f]) => [id, f.fs.state()])) };
	}

	// --- folders of the PC -------------------------------------------------------------------

	#path = (o: FolderOrder): string => `${this.#o.place!.path}/${o.name}`;
	#mount = (o: FolderOrder) => ({ readOnly: o.readOnly, inodes: "path" as const, requestTimeout: 120_000 });

	#folder(o: FolderOrder): PcFolder {
		const { id } = o, { place } = this.#o;
		const fs = new PcFolder({
			readOnly: o.readOnly, owner: place ? { uid: place.uid, gid: place.gid } : undefined,
			own: async () => {
				let d = await storageRoot(BUCKET) as unknown as FileSystemDirectoryHandle;
				for (const n of ["machines", this.#machine, "folders", id]) d = await d.getDirectoryHandle(n, { create: true });
				return d;
			},
			onTrouble: (t) => this.#say({ what: "not-saved", id, path: t.path, name: t.name }),
			onLost: (t) => this.#say({ what: "folder", id, state: "lost", error: { name: t.name, message: t.message } }),
		});
		if (o.dir) void fs.connect(o.dir);
		this.#folders.set(id, { o, fs });
		return fs;
	}

	async #mountLater(o: FolderOrder): Promise<void> {
		const f = this.#folders.get(o.id)!;
		try {
			await this.#vm!.kernel.mount(this.#path(o), f.fs as never, this.#mount(o));
			this.#say({ what: "folder", id: o.id, state: f.fs.connected ? "on" : "off" });
		} catch (e) {
			this.#say({ what: "folder", id: o.id, state: "failed", error: plain(e) });
		}
	}

	/** Add a folder, or connect one that was not connected. */
	async #addFolder(o: FolderOrder): Promise<void> {
		if (!this.#o.place) throw new CodedError("guest-refused", "the system has no place for folders");
		const old = this.#folders.get(o.id);
		// Read-only is a property of the mount.
		if (old && old.o.readOnly !== o.readOnly) await this.#dropFolder(o.id);
		const have = this.#folders.get(o.id);
		if (!have) {
			this.#folder(o);
			return this.#mountLater(o);
		}
		have.o = o;
		await have.fs.connect(o.dir);
		this.#say({ what: "folder", id: o.id, state: o.dir ? "on" : "off" });
	}

	async #dropFolder(id: string): Promise<void> {
		const f = this.#folders.get(id);
		if (!f) return;
		await f.fs.sync();
		const m = this.#vm?.kernel.mounts.get(this.#path(f.o));
		await m?.unmount().catch((e: Error) => {
			// The folder stays, and the user can close the program.
			throw /busy/i.test(e.message) ? new CodedError("device-busy", e.message) : e;
		});
		this.#folders.delete(id);
	}

	// --- the copy in a folder ------------------------------------------------------------------

	/** The machine does not move to another worker during this work, but not for ever: a drive can hang. */
	async #busy<T>(work: () => Promise<T>): Promise<T> {
		const p = work();
		void this.#vm?.session(() => Promise.race([p.then(() => {}, () => {}), new Promise<void>((f) => setTimeout(f, BUSY_MS))]));
		return p;
	}

	#setCopy(o: CopyOrder | null): void {
		// The end of an update to the folder before is of no use, and says nothing about this one.
		this.#copyEnds.abort(new CodedError("save-cancelled", "another folder"));
		const { signal } = this.#copyEnds = new AbortController(), known: Known = new Map(), pause = () => new Promise<void>((f) => setTimeout(f, 5));
		const old = this.#copy;
		let yes = o?.replace;
		this.#copy = o && new CopyKeeper(async () => {
			// It can be in its last step.
			await old?.ended;
			signal.throwIfAborted();
			const t0 = performance.now(), say = (n: Omit<Note & { what: "copy" }, "what" | "to">) => { if (!signal.aborted) this.#say({ what: "copy", to: o.id, ...n }); };
			say({ state: "works", saved: null });
			try {
				const dir = await o.dir.getDirectoryHandle(copyFolder(this.#machine), { create: true });
				const r = await this.#busy(() => updateCopy(userDir(dir), this.#top, { about: o.about, replace: yes, leave: true, known, pause, signal }));
				// The yes was for what is there now.
				if (!r.left) yes = undefined;
				say({ state: "done", saved: r.saved, bytes: r.bytes, ms: Math.round(performance.now() - t0) });
				return r.left;
			} catch (e) {
				say({ state: "failed", saved: null, error: plain(e), ...(e instanceof OtherCopyError ? { disk: e.disk } : {}) });
				throw e;
			}
		}, () => this.#device!.changes);
	}

	// --- calls of the page -----------------------------------------------------------------------

	/** The calls of storage.ts (StorageCalls). */
	async call(op: string, arg: unknown): Promise<unknown> {
		const calls: { [K in keyof StorageCalls]: (a: StorageCalls[K]["arg"]) => Promise<StorageCalls[K]["result"]> } = {
			"storage-use": () => this.#use(),
			"storage-limit": async (n) => this.#setLimit(n),
			"storage-base": async (file) => {
				if (!(this.#disk instanceof LayerDisk)) throw new CodedError("state", "the machine does not run from a file");
				await this.#disk.attach(await openBase(file));
				this.#o.base = file;
				this.#say({ what: "base", state: "ok" });
			},
			"storage-base-without": async () => {
				if (this.#disk instanceof LayerDisk) this.#disk.goOn();
				this.#say({ what: "base", state: "ok" });
			},
			"storage-save-over": async ({ file, about, whole }) => {
				if (!(this.#disk instanceof LayerDisk)) throw new CodedError("state", "the machine does not run from a file");
				// The yes was for the file that Linux runs from.
				if (!await file.isSameEntry(this.#o.base!)) throw new CodedError("disk-changed", "Linux runs from another file");
				await writeOver(this.#disk, file, about, whole ? this.#vm!.image : null, this.onSaving);
			},
			"storage-copy": async (o) => {
				if (o && this.#disk instanceof LayerDisk) throw new CodedError("state", "the machine runs from a file");
				this.#setCopy(o);
				if (o) void this.#copy!.now().catch(() => {});
			},
			"storage-copy-now": async () => {
				if (!this.#copy) throw new CodedError("disk-away", "no folder for the copy");
				await this.#copy.now();
			},
			"storage-folder": (o) => this.#addFolder(o),
			"storage-folder-off": (id) => this.#dropFolder(id),
			"storage-sync": async () => {
				await Promise.all([...this.#folders.values()].map((f) => f.fs.sync()));
				return [...this.#folders.values()].flatMap((f) => f.fs.waiting.map((p) => `${f.o.name}${p}`));
			},
		};
		const run = calls[op as keyof StorageCalls] as ((a: never) => Promise<unknown>) | undefined;
		if (!run) throw new CodedError("protocol", `unknown call ${op}`);
		return run(arg as never);
	}
}
