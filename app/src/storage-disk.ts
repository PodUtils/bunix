// SPDX-License-Identifier: 0BSD
// Storage choices in the kernel worker.

import { SegDevice, type GuestDisk } from "../../disk/src/device.ts";
import type { SegDisk } from "../../disk/src/disk.ts";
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
import { GuestSpace, NO_LIMIT } from "./guest-space.ts";
import { openFileLayer, writeOver } from "./in-place.ts";
import { PcFolder, type FolderState } from "./pc-fs.ts";
import { FolderSync } from "./share/folder-sync.ts";
import { CopyQuestion, FolderWriter } from "./share/folder-writer.ts";
import { FileRecovery } from "./share/recover-file.ts";
import type { CopyOrder, FolderOrder, StorageCalls, StorageNote, StorageOrder, StorageUse } from "./storage.ts";
import { copyFolder } from "./user-files.ts";

const BUSY_MS = 15 * 60_000;
/** Look this often (ms) if the drive of the PC has room again. */
const ROOM_MS = 3000;

interface Saved {
	folders: Record<string, FolderState>;
	/** What Linux was told about its room (guest-space.ts). */
	told: number | null;
}

type Mount = { o: FolderOrder; fs: PcFolder };
type Note = StorageNote extends infer N ? N extends StorageNote ? Omit<N, "t"> : never : never;
const plain = (e: unknown) => ({ name: (e as Error)?.name ?? "Error", message: (e as Error)?.message ?? String(e) });

export class StoredDisk<D extends GuestDisk = GuestDisk> extends SegDevice<D> implements HostDisk {
	changes = 0;
	driveFileBytes?: () => number;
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
	onSaving: (done: number, all: number) => void = () => {};
	readonly #o: StorageOrder;
	readonly #machine: string;
	readonly #say: (n: Note) => void;
	readonly #limit: Limit;
	readonly #folders = new Map<string, Mount>();
	readonly #sync = new FolderSync();
	readonly #recovery = new FileRecovery(() => this.#disk as LayerDisk, () => this.#o.base!, (state, why) => this.#say({ what: "base", state, why }));
	#disk: SegDisk | LayerDisk | null = null;
	#device: StoredDisk | null = null;
	#vm: Vm | null = null;
	#hostFull = false;
	#space = new GuestSpace({ room: () => this.#room(), tell: (n) => this.#tellGuest(n), onState: (state) => this.#say({ what: "limit", state: state === "reached" && this.#hostFull ? "full" : state }) });
	#copy: CopyKeeper | null = null;
	#copyEnds = new AbortController();
	#previousCopy: Promise<void> = Promise.resolve();
	#timer: ReturnType<typeof setInterval> | null = null;
	#roomAt = 0;
	/** The number that the Linux of this start has already. */
	#told: number | null = null;
	#parking = false;

	constructor(machine: string, o: StorageOrder, say: (n: StorageNote) => void) {
		this.#machine = machine;
		this.#o = o;
		this.#say = (n) => say({ t: "storage", ...n } as StorageNote);
		this.#limit = new Limit(o.limit ?? Infinity);
		for (const f of o.folders) this.#folder(f);
	}

	async open(home: Home, spec: DiskSpec, { onEvent, ...o }: OpenOptions): Promise<SegDisk | LayerDisk> {
		const files = this.#limit.home(home), opts: OpenOptions = { ...o, onEvent: (e) => { if (!this.#ownEvent(e)) onEvent?.(e); } }, size = Math.max(spec.size, this.#o.diskBytes);
		void this.#limit.count(home).catch(() => {});
		if (!this.#o.base) return this.#disk = (await openDisk(files, { ...spec, size }, opts)).disk;
		return this.#disk = await openFileLayer(files, { ...spec, size }, this.#o.base, { ...opts, onLost: (e) => this.#recovery.lost(e) });
	}

	device(onEnd: () => void): StoredDisk {
		const d = this.#device = new StoredDisk(this.#disk!, () => {
			this.#recovery.stop();
			if (this.#timer) clearInterval(this.#timer);
			this.#copyEnds.abort();
			onEnd();
		});
		d.driveFileBytes = () => this.#limit.used;
		d.onMoved = (n) => this.#space.moved(n);
		if (this.#o.copy) this.#setCopy(this.#o.copy);
		return d;
	}

	get #top(): SegDisk {
		const d = this.#disk!;
		return "top" in d ? d.top : d;
	}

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

	options(cmdline: string, restored: boolean, saved?: unknown): { cmdline: string; mounts?: Record<string, { fs: PcFolder; readOnly: boolean; inodes: "path"; requestTimeout: number }> } {
		const room = this.#room(), known = (saved as Saved | undefined)?.folders ?? {};
		this.#told = restored ? (saved as Saved | undefined)?.told ?? null : Math.min(NO_LIMIT, room);
		if (restored) for (const [id, f] of this.#folders) if (known[id]) f.fs.restore(known[id]);
		return {
			cmdline: room === Infinity ? cmdline : `${cmdline} bunix.free=${room}`,
			...(restored && this.#folders.size ? { mounts: Object.fromEntries([...this.#folders.values()].map((f) => [this.#path(f.o), { fs: f.fs, ...this.#mount(f.o) }])) } : {}),
		};
	}

	started(vm: Vm, restored: boolean): void {
		this.#vm = vm;
		vm.onParked = () => this.parked();
		this.#space.again(this.#told);
		for (const { o, fs } of this.#folders.values()) {
			fs.started();
			if (restored) this.#say({ what: "folder", id: o.id, state: fs.connected ? "on" : "off" });
		}
		this.#timer = setInterval(() => {
			if (this.#parking || vm.frozen) return;
			// The disk looks for room on the PC only after a request of Linux. A Linux that was told of a full drive writes nothing, and would hear that for ever.
			if (this.#hostFull && Date.now() - this.#roomAt > ROOM_MS) {
				this.#roomAt = Date.now();
				void this.#disk?.maintain(true).catch(() => {});
			}
			void this.#space.look();
			this.#copy?.look();
		}, 1000);
		if (!restored) for (const { o } of this.#folders.values()) void this.#mountLater(o);
	}

	#flush(f: Mount, snapshot = false): Promise<void> {
		return this.#sync.wait(f.fs, f.o.name, (e) => this.#say({ what: "folder", id: f.o.id, state: "failed", error: plain(e) }), snapshot);
	}

	async parked(): Promise<Saved> {
		const all = [...this.#folders];
		this.#parking = true;
		try {
			await Promise.all([this.#sync.copy(this.#copy?.ended ?? this.#previousCopy), ...all.map(([, f]) => this.#flush(f, true))]);
			return { folders: Object.fromEntries(all.map(([id, f]) => [id, f.fs.state()])), told: this.#space.told };
		} finally {
			this.#parking = false;
		}
	}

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

	async #addFolder(o: FolderOrder): Promise<void> {
		if (!this.#o.place) throw new CodedError("guest-refused", "the system has no place for folders");
		const old = this.#folders.get(o.id);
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
		await this.#flush(f);
		const m = this.#vm?.kernel.mounts.get(this.#path(f.o));
		await m?.unmount().catch((e: Error) => {
			throw /busy/i.test(e.message) ? new CodedError("device-busy", e.message) : e;
		});
		this.#folders.delete(id);
	}

	async #busy<T>(work: () => Promise<T>): Promise<T> {
		const p = work();
		void this.#vm?.session(async () => {
			let timer: ReturnType<typeof setTimeout> | undefined;
			try {
				await Promise.race([p.catch(() => {}), new Promise<void>((done) => { timer = setTimeout(done, BUSY_MS); })]);
			} finally {
				clearTimeout(timer);
			}
		});
		return p;
	}

	#setCopy(o: CopyOrder | null): Promise<void> {
		this.#copyEnds.abort(new CodedError("save-cancelled", "another folder"));
		const { signal } = this.#copyEnds = new AbortController(), pause = () => new Promise<void>((f) => setTimeout(f, 5));
		const previous = this.#previousCopy = this.#copy?.ended ?? this.#previousCopy;
		const writer = o && new FolderWriter(o);
		this.#copy = o && new CopyKeeper(async () => {
			await previous;
			signal.throwIfAborted();
			const t0 = performance.now(), say = (n: Omit<Note & { what: "copy" }, "what" | "to">) => { if (!signal.aborted) this.#say({ what: "copy", to: o.id, ...n }); };
			say({ state: "works", saved: null });
			try {
				const dir = await o.dir.getDirectoryHandle(copyFolder(this.#machine), { create: true });
				const r = await this.#busy(() => writer!.update(dir, this.#top, this.#vm?.image ?? null, signal, pause));
				say({ state: "done", saved: r.saved, bytes: r.bytes, ms: Math.round(performance.now() - t0) });
				return r.left;
			} catch (e) {
				say({ state: "failed", saved: null, error: plain(e), ...(e instanceof CopyQuestion ? { disk: e.disk, approval: e.approval } : {}) });
				throw e;
			}
		}, () => this.#device!.changes);
		return previous;
	}

	async call(op: string, arg: unknown): Promise<unknown> {
		if (this.#parking && (op === "storage-copy" || op === "storage-copy-now")) throw new CodedError("device-busy", "the machine is saving");
		const calls: { [K in keyof StorageCalls]: (a: StorageCalls[K]["arg"]) => Promise<StorageCalls[K]["result"]> } = {
			"storage-use": () => this.#use(),
			"storage-limit": async (n) => this.#setLimit(n),
			"storage-base": async (file) => {
				if (!(this.#disk instanceof LayerDisk)) throw new CodedError("state", "the machine does not run from a file");
				await this.#recovery.attach(file);
				this.#o.base = file;
				this.#say({ what: "base", state: "ok" });
			},
			"storage-base-without": async () => {
				if (!(this.#disk instanceof LayerDisk)) throw new CodedError("state", "the machine does not run from a file");
				this.#recovery.without();
			},
			"storage-save-over": async ({ file, about, whole }) => {
				if (!(this.#disk instanceof LayerDisk)) throw new CodedError("state", "the machine does not run from a file");
				if (!await file.isSameEntry(this.#o.base!)) throw new CodedError("disk-changed", "Linux runs from another file");
				const root = await globalThis.navigator?.storage?.getDirectory();
				if (!root || !await root.resolve(file)) throw new CodedError("state", "Save to a new file. Another program can change the original.");
				await writeOver(this.#disk, file, about, whole ? this.#vm!.image : null, this.onSaving);
			},
			"storage-copy": async (o) => {
				if (o && this.#disk instanceof LayerDisk) throw new CodedError("state", "the machine runs from a file");
				const stopped = this.#setCopy(o);
				if (this.#copy) void this.#copy.now().catch(() => {});
				await stopped;
			},
			"storage-copy-now": async () => {
				if (!this.#copy) throw new CodedError("disk-away", "no folder for the copy");
				await this.#copy.now();
			},
			"storage-folder": (o) => this.#addFolder(o),
			"storage-folder-off": (id) => this.#dropFolder(id),
			"storage-sync": async () => {
				await Promise.all([...this.#folders.values()].map((f) => this.#flush(f)));
				return [...this.#folders.values()].flatMap((f) => f.fs.waiting.map((p) => `${f.o.name}${p}`));
			},
		};
		const run = calls[op as keyof StorageCalls] as ((a: never) => Promise<unknown>) | undefined;
		if (!run) throw new CodedError("protocol", `unknown call ${op}`);
		return run(arg as never);
	}
}
