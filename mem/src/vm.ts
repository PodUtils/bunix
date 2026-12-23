// SPDX-License-Identifier: 0BSD
// One kernel in one worker: opens the disks, decides between a resume and a
// cold boot, and freezes the machine into its snapshot file. A worker runs at
// most one Vm in its life, because only the end of the worker gives the
// guest's memory back.

import { createKernelOn } from "unkernel-sdk/core/create-kernel.ts";
import { bundledBoot } from "unkernel-sdk/core/kernel.ts";
import type { CreateKernelOptions, KernelInstance } from "unkernel-sdk/core/instance.ts";
import type { BlockDevice, DiskSnapshotState } from "unkernel-sdk/core/block.ts";
import type { KernelSnapshot } from "unkernel-sdk/core/snapshot.ts";
import type { OpfsDisk } from "unkernel-sdk/core/opfs-disk.ts";
import { DistroDisk } from "unkernel-sdk/core/distro.ts";
import { spawnCpu, whyNoCpus } from "./cpus.ts";
import { openDataDisk } from "unkernel-sdk/web/disk.ts";
import { GuestAgent, type GuestMem } from "./agent.ts";
import { CHUNK } from "./chunkstore.ts";
import { Codec } from "./codec.ts";
import { opfsDir, openWait } from "./files.ts";
import { CodedError, faultOf, type Fault } from "./codes.ts";
import { disksDiffer, goodElsewhere, metaMatches, snapshotMatches, type Differs, type GuardedDisk, type PageState, type Match, type MachineNow, type MachineSource, type SnapMeta } from "./guard.ts";
import { CachedImage, httpSource, type ImageSource, type ImageStats } from "./image.ts";
import { fetchRest } from "./prefetch.ts";
import { GuestLink } from "./netlink.ts";
import { SnapFile, type LoadStats, type SaveStats } from "./snapfile.ts";

/** Plain data: the page posts it to the worker. */
export interface VmConfig {
	/** The compiled kernel. The page compiles it once for all workers. */
	module: WebAssembly.Module;
	/** Names the kernel build, for the snapshot. */
	kernelId: string;
	/** Names the form of the saved host state and the set of devices, for the snapshot (guard.ts). */
	abi: string;
	/** The bytes of codec.wasm. */
	codec: ArrayBuffer;
	/** The directory of the snapshot of this machine. */
	dir: string;
	/** The storage bucket of all directories here. Default: the root of the origin. */
	bucket?: string;
	/** The root image. */
	image?: {
		sha256: string;
		size: number;
		/** The directory of its chunks. Machines with the same image share it. */
		dir: string;
		/** Hashes of the chunks, from the publisher (image.ts). */
		hashes?: Uint8Array | null;
		/** Where it is, if VmHooks.imageSource does not say it. */
		url?: string;
		ramMiB?: number;
		idleMs?: number;
		/** Keep a list of all reads (CachedImage.trace). */
		trace?: boolean;
	};
	/** The writable disk. */
	data?: { name: string; sizeMiB?: number };
	mac?: string;
	/** Options that go to createKernel as they are. */
	boot: Pick<CreateKernelOptions, "memoryMiB" | "zram" | "zswap" | "codeCacheMiB" | "cpus" | "cmdline" | "usb" | "consoleSize">;
	/** Drop the page cache when it is larger than this (0: never). */
	guestCacheMiB?: number;
	/** Ignore and delete the snapshot. */
	fresh?: boolean;
	/** Do not ask VmHooks.source: its machine could not be loaded. */
	noSource?: boolean;
	/** The program of the guest that stays and answers (agent.ts). */
	agent: { file: string; args: string[] };
	/** The kernel can save a stopped program (podos patch linux/0005): do not refuse it. */
	savesStopped?: boolean;
	/** Code of the guest that was translated ahead of time (aot/), for a kernel and an SDK that take it. */
	packs?: WebAssembly.Module[];
	/** Plain data for the hooks of the worker. */
	extra?: unknown;
}

/** A disk that the worker's own code opened. */
export interface HostDisk extends BlockDevice {
	/** Bytes that the disk takes in the storage of the browser. */
	readonly storedBytes?: number;
	close?(): void;
}

/** What another entry of the worker can put in place of the parts here (serve-vm.ts). */
export interface VmHooks {
	/** Open the writable disk. Default: the OpfsDisk of the SDK. The disk must obey GuardedDisk. */
	openData?(cfg: VmConfig, log: (m: string) => void): Promise<HostDisk>;
	/** More devices and other options of createKernel. They must be the same at each start, because a snapshot fits only the same devices. */
	options?(cfg: VmConfig, restored: boolean): Partial<CreateKernelOptions>;
	/** The kernel runs: it was booted or restored. */
	started?(vm: Vm, restored: boolean): void;
	/** The guest stands still for a save. Another worker can go on with it, so what is only in the memory of this one must go to its place now. An error stops the save. */
	parked?(): Promise<void>;
	/** Disks after the writable one. */
	moreDisks?(cfg: VmConfig, log: (m: string) => void): Promise<HostDisk[]>;
	/** Where the bytes of the image come from. Default: one file at VmConfig.image.url. */
	imageSource?(cfg: VmConfig): ImageSource;
	/** Asked when the snapshot file does not match. The answer goes through the same rule. */
	source?(cfg: VmConfig, now: MachineNow): Promise<MachineSource | null>;
}

export interface BootReport {
	/** "source": the memory came from VmHooks.source. */
	how: "resumed" | "booted" | "source";
	/** Why the snapshot was not used. */
	why?: Differs;
	ms: number;
	/** The parts: files open, disks open, kernel ready. */
	openMs: number;
	load?: LoadStats;
	savedAt?: number;
	/** After a resume: the page at the time of the save. */
	page?: PageState;
}

export interface FreezeReport extends SaveStats {
	/** The time from the call to the moment the guest was parked. */
	parkMs: number;
	/** The time to read the file back and compare its checksums. */
	verifyMs: number;
	tries: number;
}

export interface VmStats {
	guest: GuestMem | null;
	/**
	 * Bytes of guest memory that the renderer holds, and that a compacted
	 * machine needs. Both are estimates from the guest's counters: the first
	 * is the largest use since the boot or resume, because a page that was
	 * used once stays; the second is the use now without the page cache.
	 */
	peakUsed: number;
	needed: number;
	wasmBytes: number;
	image: ImageStats | null;
	/** Bytes that the data disk has in files. */
	dataBytes: number;
	/** The part of the last second in which the guest ran, 0 to 1. */
	busy: number;
	/** performance.timeOrigin based time since when the guest has been quiet, or null. */
	quietSince: number | null;
	sessions: number;
	frames: number;
	jitBytes: number;
	/** The snapshot file still matches the disks: a new start would resume from it. */
	saved: boolean;
	/** The last save is also as new as the guest: it only waited since then. */
	fresh: boolean;
	/** The whole image is here, so Linux needs no server for it. */
	offline: boolean;
}

/** Thrown by startVm when a snapshot matched but could not be loaded. The worker is of no more use. */
export class ResumeError extends CodedError {
	constructor(f: Fault, options?: ErrorOptions) {
		super(f.code, f.detail, options);
		this.name = "ResumeError";
	}
}

const MiB = 1048576;
const wall = () => performance.timeOrigin + performance.now();
export const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
export const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** The cached image as a disk of the SDK. */
function imageDisk(im: CachedImage): BlockDevice {
	const state = (): DiskSnapshotState => ({ name: "image", identity: im.identity, gen: 0 });
	return {
		size: Math.floor(im.size / 512) * 512,
		readOnly: true,
		read: (off, views) => im.read(off, views),
		write: () => { throw new Error("the image is read-only"); },
		snapshotState: state,
		snapshotSeal: () => ({ state: state(), done: Promise.resolve() }),
	};
}

/**
 * The names of an OpfsDisk's files are not crash-durable, so a power loss can
 * lose a whole file that the header does not miss. The stored size is in the
 * stamp, so that such a disk does not match its snapshot.
 */
function withStamp(d: OpfsDisk): OpfsDisk {
	const state = d.snapshotState.bind(d);
	d.snapshotState = () => ({ ...state(), stamp: `bytes=${d.storedBytes}` });
	return d;
}

export class Vm {
	readonly report: BootReport;
	readonly kernel: KernelInstance;
	/** The root image with its chunks. */
	readonly image: CachedImage | null;
	#cfg: VmConfig;
	#snap: SnapFile;
	#data: HostDisk | null;
	#more: HostDisk[];
	/** All disks, in the order of a snapshot. */
	#disks: readonly GuardedDisk[];
	/** The snapshot that this worker loaded or saved last. */
	#savedMeta: SnapMeta | null;
	#link: GuestLink | null;
	#agent: GuestAgent | null = null;
	#mem: GuestMem | null = null;
	#peak = 0;
	#busy = 1;
	#quietSince: number | null = null;
	#tick: ReturnType<typeof setInterval>;
	#last = { t: performance.now(), idle: 0, frames: 0 };
	#hold: ((d: "stop" | "continue") => void) | null = null;
	#background = new AbortController();
	#sessions = 0;
	#parked: () => Promise<void> | undefined = () => undefined;
	#fetching = false;
	/** A snapshot of another release is still in the file: see settle(). */
	#others: boolean;
	frozen = false;

	private constructor(cfg: VmConfig, kernel: KernelInstance, report: BootReport, parts: { snap: SnapFile; image: CachedImage | null; data: HostDisk | null; more: HostDisk[]; link: GuestLink | null; disks: readonly GuardedDisk[]; saved: SnapMeta | null; others: boolean }) {
		this.#cfg = cfg;
		this.kernel = kernel;
		this.report = report;
		this.#snap = parts.snap;
		this.image = parts.image;
		this.#data = parts.data;
		this.#more = parts.more;
		this.#disks = parts.disks;
		this.#savedMeta = parts.saved;
		this.#others = parts.others;
		this.#at = { traffic: 0, t: performance.now(), idle: this.#idleMs() };
		this.#link = parts.link;
		this.#peak = (report.load?.pages ?? 0) * 4096;
		this.#tick = setInterval(() => void this.#sample(), 1000);
	}

	/** Fetch the rest of the image while the guest is quiet. The page asks for it when the user has a prompt. */
	fetchRest(): void {
		if (this.image && !this.#fetching) void fetchRest(this.image, () => this.#busy < 0.5, this.#background.signal);
		this.#fetching = true;
	}

	static async start(cfg: VmConfig, port: MessagePort | null, log: (m: string) => void, onOutput: (b: Uint8Array) => void, hooks: VmHooks = {}): Promise<Vm> {
		const t0 = performance.now();
		const codec = new Codec(cfg.codec);
		const [snapDir, imageDir] = await Promise.all([opfsDir(cfg.dir, cfg.bucket), cfg.image ? opfsDir(cfg.image.dir, cfg.bucket) : null]);
		const openData = hooks.openData ?? ((c: VmConfig) => openDataDisk({
			backend: "opfs", template: bundledBoot(c.module).datadisk!, name: c.data!.name, size: (c.data!.sizeMiB ?? 0) * MiB || undefined, log,
		}).then(withStamp));
		const [snap, image, data, more] = await Promise.all([
			openWait(snapDir, "snapshot").then((f) => new SnapFile(f, codec)),
			cfg.image ? CachedImage.open({
				id: { sha256: cfg.image.sha256, size: cfg.image.size }, hashes: cfg.image.hashes, source: hooks.imageSource?.(cfg) ?? httpSource(cfg.image.url!), dir: imageDir!, codec,
				ramBytes: (cfg.image.ramMiB ?? 16) * MiB, idleMs: cfg.image.idleMs, log,
			}) : null,
			cfg.data ? openData(cfg, log) : null,
			hooks.moreDisks?.(cfg, log) ?? [],
		]);
		if (image && cfg.image!.trace) image.trace = [];
		const link = port ? new GuestLink(port, unhex(cfg.mac ?? "52:54:00:12:34:56")) : null;
		const distro = image ? await DistroDisk.open(imageDisk(image), { name: "image", sha256: /^[0-9a-f]{64}$/.test(cfg.image!.sha256) ? cfg.image!.sha256 : undefined, log }) : undefined;
		const cpus = cfg.boot.cpus ?? 1;
		// The order of the disks is the order in which createKernel attaches them.
		const disks = [...(distro ? [distro] : []), ...(data ? [data] : []), ...more];
		const openMs = performance.now() - t0;

		let restore: KernelSnapshot | undefined, load: LoadStats | undefined, savedAt: number | undefined;
		const now: MachineNow = { kernelId: cfg.kernelId, abi: cfg.abi, cpus, memoryBytes: (cfg.boot.memoryMiB ?? 512) * MiB, disks };
		const m: Match = cfg.fresh ? { ok: false, code: "snapshot-unwanted", detail: "" } : snapshotMatches(snap, now);
		const from = (meta: SnapMeta, read: MachineSource["load"]) => {
			const h = meta.host as Omit<KernelSnapshot, "memory" | "input" | "load"> & { input: string };
			savedAt = meta.savedAt;
			restore = {
				...h, input: unb64(h.input), memory: new Uint8Array(0), memoryBytes: meta.memoryBytes,
				load: async (dst, usedEnd) => void (load = await read(dst, usedEnd)),
			};
		};
		let how: BootReport["how"] = "booted", others = false;
		if (m.ok) {
			from(m.meta, (dst, usedEnd) => snap.load(dst, usedEnd));
			how = "resumed";
		} else {
			if (snap.present) log(`snapshot not used: ${m.code} ${m.detail}`);
			// The release that made it can still go on with it, until this one has shown that it runs.
			others = snap.present && (goodElsewhere(m.code) || m.code === "snapshot-unwanted");
			if (!others) {
				snap.clear();
				snap.trim();
			}
			const src = cfg.noSource ? null : await hooks.source?.(cfg, now), ok = src && metaMatches(src.meta, now);
			if (ok?.ok) {
				from(ok.meta, (dst, usedEnd) => src!.load(dst, usedEnd));
				how = "source";
				// The saved card has the address of the machine that was saved, and this one has its own.
				const { devices } = restore!;
				if (devices.network && cfg.mac) devices.network = { mac: [...unhex(cfg.mac)] };
			} else if (ok) log(`the machine of the source is not used: ${ok.code} ${ok.detail}`);
		}
		// The image names the part that a boot reads. Fetch it at once, not read by read.
		if (!restore && image && distro?.info.prefetch) void image.fetchRange(0, Math.min(image.store.chunks, Math.ceil(distro.info.prefetch / CHUNK)));

		let first: ((b: Uint8Array) => void) | null = onOutput;
		try {
			const kernel = await createKernelOn({
				defaultKernel: () => cfg.module, spawnCpu, whyNoCpus,
			}, {
				// A guest that got fewer CPUs than it was asked for keeps that number.
				...cfg.boot, ...hooks.options?.(cfg, restore !== undefined), cpus: restore?.cpus ?? cpus, kernel: cfg.module, distro, disks: [...(data ? [data] : []), ...more],
				net: link as never, vsock: true, restore, log,
				...(cfg.packs?.length ? { packs: { packs: cfg.packs } } : {}),
			});
			kernel.onOutput((b) => first?.(b));
			const report: BootReport = { how, why: m.ok ? undefined : { code: m.code, detail: m.detail }, ms: performance.now() - t0, openMs, load, savedAt, page: how === "resumed" && m.ok ? m.meta.page : undefined };
			const vm = new Vm(cfg, kernel, report, { snap, image, data, more, link, disks, saved: how === "resumed" && m.ok ? m.meta : null, others });
			void kernel.exited.then(() => (first = null));
			vm.#parked = () => hooks.parked?.();
			hooks.started?.(vm, restore !== undefined);
			return vm;
		} catch (e) {
			const f = faultOf(e);
			// Without memory a boot does not work either, and the saved machine is good when the user has closed something.
			if (!restore || f.code === "no-memory" && how === "resumed") throw e;
			// Another fault can be one of this moment. The save goes when the boot after this has shown that it runs.
			if (how === "resumed" && f.code === "snapshot-damaged") snap.clear();
			throw new ResumeError(f, { cause: e });
		}
	}

	/** Bytes that went in or out of the console. */
	traffic = 0;
	/** The guest at the last save: its traffic, the time, and its idle time. */
	#at = { traffic: 0, t: 0, idle: 0 };

	#idleMs(): number {
		const s = this.kernel.kernel.stats;
		return s.idleMs + (s.idleFrom ? performance.now() - s.idleFrom : 0);
	}

	/** The last save is as good as a new one: the disks are as they were, and since then the guest only waited. */
	get asSaved(): boolean {
		const worked = performance.now() - this.#at.t - (this.#idleMs() - this.#at.idle);
		return this.#isSaved() && this.traffic === this.#at.traffic && worked < 500;
	}

	/** Run `fn` as a session: a program of the host in the guest, which a freeze would cut off. */
	async session<T>(fn: () => Promise<T>): Promise<T> {
		this.#sessions++;
		try {
			return await fn();
		} finally {
			this.#sessions--;
			// Who ran one program often runs the next one soon.
			this.#quietSince = null;
		}
	}

	/** Start the guest agent. Its first answer means that user space runs. */
	async startAgent(): Promise<void> {
		const { file, args } = this.#cfg.agent;
		this.#agent = new GuestAgent(await this.kernel.spawn(file, args, { pty: false, user: "root" }) as never);
		await this.#sample();
		this.settle();
	}

	/** Ask the program of the guest one question (agent.ts). Null: it does not run now. */
	async askGuest(line: string): Promise<Record<string, unknown> | null> {
		return this.frozen ? null : await this.#agent?.ask(line) ?? null;
	}

	/** This release runs: a snapshot that only another release could use has no more use. */
	settle(): void {
		if (!this.#others) return;
		this.#others = false;
		this.#snap.clear();
		this.#snap.trim();
	}

	async #sample(): Promise<void> {
		const now = performance.now(), frames = this.#link?.frames ?? 0, idle = this.#idleMs();
		const dt = now - this.#last.t;
		if (dt >= 100) {
			this.#busy = Math.min(1, Math.max(0, 1 - (idle - this.#last.idle) / dt));
			const moved = frames - this.#last.frames > dt / 20;
			this.#last = { t: now, idle, frames };
			if (this.#busy > 0.1 || moved || this.#sessions) this.#quietSince = null;
			else this.#quietSince ??= wall();
		}
		const agent = this.#agent;
		if (this.frozen || !agent) return;
		try {
			const g = this.#mem = await agent.mem();
			this.#peak = Math.max(this.#peak, this.#outside(g) + g.total - g.free);
			const limit = (this.#cfg.guestCacheMiB ?? 0) * MiB;
			if (limit && g.cached > limit) await agent.dropCaches();
		} catch {
			// A freeze or an exit ended its session. A newer agent stays.
			if (this.#agent === agent) this.#agent = null;
		}
	}

	/** Memory that the guest does not count in MemTotal: the kernel's image and its page table. */
	#outside(g: GuestMem): number {
		return this.kernel.kernel.memory.buffer.byteLength - g.total;
	}

	/** Whether a new start would resume from the snapshot file: no disk was written after it. */
	#isSaved(): boolean {
		const meta = this.#savedMeta;
		return !!meta && !disksDiffer(meta.disks, this.#disks);
	}

	stats(): VmStats {
		const g = this.#mem;
		return {
			guest: g, peakUsed: this.#peak, needed: g ? this.#outside(g) + g.total - g.free - g.cached : 0,
			wasmBytes: this.kernel.kernel.memory.buffer.byteLength,
			image: this.image?.stats() ?? null, dataBytes: this.#data?.storedBytes ?? 0,
			busy: this.#busy, quietSince: this.#quietSince, sessions: this.#sessions,
			saved: this.#isSaved(), fresh: this.asSaved, offline: this.image?.store.complete ?? true, frames: this.#link?.frames ?? 0, jitBytes: (this.kernel.stats().jit as { bytes?: number }).bytes ?? 0,
		};
	}

	/**
	 * Save the machine and hold it still. When this resolves, the machine is
	 * frozen: its snapshot is on disk, matches the disks, and stays so until
	 * thaw(), because no guest code runs. If it rejects, the guest runs on
	 * and there is no snapshot.
	 * `keepCaches`: save the page cache of the guest too, for a machine that
	 * others start.
	 */
	async freeze(signal?: AbortSignal, keepCaches = false, page?: () => PageState): Promise<FreezeReport> {
		if (this.frozen) throw new CodedError("state", "the machine is frozen");
		const t0 = performance.now();
		// The kernel cannot park a stopped program: it would hold the whole
		// guest for 2 s and then give up. So ask first, which costs 1 ms.
		const stopped = this.#cfg.savesStopped ? [] : await Promise.race([this.#agent?.stopped().catch(() => []), new Promise<string[]>((r) => setTimeout(r, 1000, []))]);
		if (stopped?.length) throw new CodedError("task-stopped", stopped.join(", "));
		this.#agent?.stop();
		this.#agent = null;
		for (let tries = 1; ; tries++) {
			await this.#link?.pause();
			try {
				return await this.#freezeOnce(t0, tries, signal, keepCaches, page);
			} catch (e) {
				this.#link?.resume();
				this.#snap.clear();
				this.#savedMeta = null;
				// A request was in flight, or a task did not park: the guest needs a moment.
				// A task that did not park held the guest for 2 s, so that is tried only once more.
				const { code, detail } = faultOf(e), most = { "task-busy": 2, "device-busy": 5 }[code as string] ?? 1;
				if (tries < most && !signal?.aborted) {
					await new Promise((r) => setTimeout(r, 50 * tries));
					continue;
				}
				void this.startAgent().catch(() => {});
				throw new CodedError(code, detail, { cause: e });
			}
		}
	}

	#freezeOnce(t0: number, tries: number, signal: AbortSignal | undefined, keepCaches: boolean, page?: () => PageState): Promise<FreezeReport> {
		return new Promise((resolve, reject) => {
			let report: FreezeReport;
			this.kernel.snapshot({
				inPlace: true, dropCaches: !keepCaches, commitTimeoutMs: 120_000,
				commit: async (s, given) => {
					const parkMs = performance.now() - t0;
					await this.#parked();
					const { memory, freeMap, freeBytes: _, load: _l, input, ...host } = s;
					const meta: SnapMeta = {
						version: 2, kernelId: this.#cfg.kernelId, abi: this.#cfg.abi, cpus: this.#cfg.boot.cpus ?? 1, memoryBytes: memory.byteLength,
						savedAt: Date.now(), disks: s.disks, host: { ...host, input: b64(input) }, page: page?.(),
					};
					const stop = signal ? AbortSignal.any([given, signal]) : given;
					const saved = await this.#snap.save(memory, freeMap, meta, stop);
					// The machine lives on only in this file soon, so read it back first.
					const t1 = performance.now();
					await this.#snap.verify(stop);
					this.#savedMeta = meta;
					report = { ...saved, verifyMs: performance.now() - t1, parkMs, tries };
				},
				hold: () => new Promise<"stop" | "continue">((r) => {
					this.#hold = r;
					this.frozen = true;
					resolve(report);
				}),
			}).then(() => {}, reject);
		});
	}

	/**
	 * Let a frozen machine run on. The snapshot stays valid until the guest's
	 * first disk write, which makes the disk's generation number larger.
	 */
	thaw(): void {
		if (!this.frozen) throw new CodedError("state", "the machine is not frozen");
		this.frozen = false;
		this.#at = { traffic: this.traffic, t: performance.now(), idle: this.#idleMs() };
		this.#hold!("continue");
		this.#hold = null;
		this.#link?.resume();
		void this.startAgent().catch(() => {});
	}

	/** End a frozen machine. The snapshot keeps it, and the worker can go. */
	async release(): Promise<void> {
		if (!this.frozen) throw new CodedError("state", "the machine is not frozen");
		this.#hold!("stop");
		await this.kernel.exited;
		this.close();
	}

	/** Close the files, so that the next worker gets them at once. */
	close(): void {
		clearInterval(this.#tick);
		this.#background.abort();
		this.#link?.close();
		this.image?.close();
		this.#snap.close();
		// A stopped kernel's SDK instance does not close disks that it did not open.
		this.#data?.close?.();
		for (const d of this.#more) d.close?.();
	}
}

const unhex = (mac: string) => Uint8Array.from(mac.split(":"), (x) => parseInt(x, 16));
