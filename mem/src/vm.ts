// SPDX-License-Identifier: 0BSD
// One kernel in one worker: opens the disks, decides between a resume and a cold boot, and freezes the machine into its snapshot file.
// A worker runs at most one Vm in its life, because only the end of the worker gives the guest's memory back.
import { createKernelOn } from "unkernel-sdk/core/create-kernel.ts";
import type { CreateKernelOptions, KernelInstance } from "unkernel-sdk/core/instance.ts";
import type { KernelSnapshot } from "unkernel-sdk/core/snapshot.ts";
import { DistroDisk } from "unkernel-sdk/core/distro.ts";
import { spawnCpu, whyNoCpus } from "./cpus.ts";
import { GuestAgent, setGuestClock, stoppedTasks, waitGuest, type GuestMem } from "./agent.ts";
import { CHUNK } from "./chunkstore.ts";
import { Codec } from "./codec.ts";
import { opfsDir } from "./files.ts";
import { CodedError, faultOf, type Fault } from "./codes.ts";
import { disksDiffer, metaMatches, type Differs, type GuardedDisk, type PageState, type Match, type MachineNow, type MachineSource, type SnapMeta } from "./guard.ts";
import { CachedImage, httpSource, type ImageSource, type ImageStats } from "./image.ts";
import { fetchRest } from "./prefetch.ts";
import { SaveActivity } from "./vm-activity.ts";
import { GuestLink } from "./netlink.ts";
import { imageDisk, sdkDisk } from "./vm-disks.ts";
import { ResumeError, unhex } from "./vm-error.ts";
import { retainDiskPoints, openRecoveryPoint } from "./disk-points.ts";
import { prepareColdBoot, restoreMemory, withBootHandles } from "./vm-snapshot.ts";
import { SnapFile, type LoadStats } from "./snapfile.ts";
import type { BootReport, FreezeOptions, FreezeReport, HostDisk, VmConfig, VmHooks, VmStats, WakeReason } from "./vm-config.ts";
export type * from "./vm-config.ts";
export { ResumeError };
const MiB = 1048576;
/** After a longer stop (ms) the monotonic clock of the guest goes on as if no time had passed: its watchdogs have limits of minutes. */
const STILL = 30_000;
/** Ask for the jobs of the user when the guest has been quiet for this long, and then this often (ms). */
const JOBS_AFTER = 300, JOBS_EVERY = 5000;
/** Look at the guest this often (ms). */
const LOOK = 500;
/** An agent that has not answered after this time counts as one that cannot, and one that ended is started again after this time (ms). */
const AGENT_LATE = 10_000, AGENT_AGAIN = 30_000;
const wall = () => performance.timeOrigin + performance.now();
export const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
export { unb64 } from "./vm-snapshot.ts";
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
	agent: GuestAgent | null = null;
	#mem: GuestMem | null = null;
	#peak = 0;
	#busy = 1;
	readonly #activity = new SaveActivity();
	#tick: ReturnType<typeof setInterval>;
	#last = { t: performance.now(), idle: 0, frames: 0 };
	readonly #log: (m: string) => void;
	#hold: ((d: "stop" | "continue" | "continue-still") => void) | null = null;
	#background = new AbortController();
	#sessions = 0;
	/** The guest stands still for a save, and another worker can go on with it: what is only in the memory of this one must go to its place now. An error stops the save. The result (plain data) is in the saved machine, and VmHooks.options gets it. */
	onParked: (() => Promise<unknown>) | null = null;
	#fetching = false;
	/** A snapshot of another release is still in the file: see settle(). */
	#others: boolean;
	frozen = false;
	/** Who stopped the guest: park (it goes on when something needs it), a call, or the end of the page. */
	#owner: "park" | "call" | "end" = "call";
	/** Something came for the guest while it could not go on by itself. */
	#needed: WakeReason | null = null;
	/** The file head for the memory this worker last saved or restored. */
	#savedId: string | undefined;
	/** The save that this guest came from. */
	readonly #from: string | undefined;
	/** Ends the save of a guest that is on its way to be parked. */
	#parking: AbortController | null = null;
	#heldAt = 0;
	/** A freeze is on its way, so nobody asks the guest anything. */
	#freezing = false;
	/** Undefined: nobody has asked since the guest had something to do. */
	#jobs: string[] | null | undefined;
	#jobsAt = 0;
	/** A parked guest goes on by itself. */
	onWake: ((why: WakeReason) => void) | null = null;

	private constructor(cfg: VmConfig, kernel: KernelInstance, report: BootReport, log: (m: string) => void, parts: { snap: SnapFile; image: CachedImage | null; data: HostDisk | null; more: HostDisk[]; link: GuestLink | null; disks: readonly GuardedDisk[]; saved: SnapMeta | null; others: boolean }) {
		this.#cfg = cfg; this.#log = log;
		this.kernel = kernel; this.report = report;
		this.#snap = parts.snap; this.image = parts.image; this.#from = parts.snap.current;
		this.#data = parts.data;
		this.#more = parts.more; this.#disks = parts.disks;
		this.#savedMeta = parts.saved; this.#others = parts.others;
		this.#savedId = parts.saved ? parts.snap.current : undefined;
		this.#link = parts.link;
		if (this.#link) this.#link.onWant = () => this.#need("network");
		kernel.kernel.onHeldIrq = () => this.#need("event");
		this.#peak = (report.load?.pages ?? 0) * 4096;
		this.#tick = setInterval(() => void this.#sample(), LOOK);
	}

	/** Fetch the rest of the image while the guest is quiet. One that stands still leaves all room, and its last load says nothing. The page asks for it when the user has a prompt. */
	fetchRest(): void {
		if (this.image && !this.#fetching) void fetchRest(this.image, () => this.frozen || this.#busy < 0.5, this.#background.signal);
		this.#fetching = true;
	}

	static async start(cfg: VmConfig, port: MessagePort | null, log: (m: string) => void, onOutput: (b: Uint8Array) => void, hooks: VmHooks = {}): Promise<Vm> {
		return withBootHandles(async keep => {
			const t0 = performance.now();
			const codec = new Codec(cfg.codec);
			const [snapDir, imageDir] = await Promise.all([opfsDir(cfg.dir, cfg.bucket), cfg.image ? opfsDir(cfg.image.dir, cfg.bucket) : null]);
			const openData = hooks.openData ?? sdkDisk;
			const [snap, image, data, more] = await Promise.all([
				// Its own buffers: the image cache works while a save goes on.
				SnapFile.open(snapDir, new Codec(cfg.codec)).then(keep),
				cfg.image ? CachedImage.open({
					id: { sha256: cfg.image.sha256, size: cfg.image.size }, hashes: cfg.image.hashes, source: hooks.imageSource?.(cfg) ?? httpSource(cfg.image.url!), dir: imageDir!, codec,
					ramBytes: (cfg.image.ramMiB ?? 16) * MiB, idleMs: cfg.image.idleMs, log,
				}).then(keep) : null,
				cfg.data ? openData(cfg, log).then(keep) : null,
				hooks.moreDisks?.(cfg, log).then(list => list.map(keep)) ?? [],
			]);
			if (image && cfg.image!.trace) image.trace = [];
			const link = port ? keep(new GuestLink(port, unhex(cfg.mac ?? "52:54:00:12:34:56"))) : null;
			const distro = image ? await DistroDisk.open(imageDisk(image), { name: "image", sha256: /^[0-9a-f]{64}$/.test(cfg.image!.sha256) ? cfg.image!.sha256 : undefined, log }) : undefined;
			const cpus = cfg.boot.cpus ?? 1;
			// The order of the disks is the order in which createKernel attaches them.
			const disks = [...(distro ? [distro] : []), ...(data ? [data] : []), ...more];
			const openMs = performance.now() - t0;

			let restore: KernelSnapshot | undefined, load: LoadStats | undefined, savedAt: number | undefined;
			const now: MachineNow = { kernelId: cfg.kernelId, abi: cfg.abi, cpus, memoryBytes: (cfg.boot.memoryMiB ?? 512) * MiB, disks };
			const m: Match = await openRecoveryPoint(snap, now, cfg.fresh);
			const from = (meta: SnapMeta, read: MachineSource["load"]) => {
				savedAt = meta.savedAt;
				restore = restoreMemory(meta, async (dst, usedEnd) => void (load = await read(dst, usedEnd)));
			};
			let how: BootReport["how"] = "booted", others = false;
			const loaded = snap.current;
			if (m.ok) {
				from(m.meta, (dst, usedEnd) => snap.load(dst, usedEnd));
				how = "resumed";
			} else {
				if (snap.present) log(`snapshot not used: ${m.code} ${m.detail}`);
				others = await prepareColdBoot(snap, m);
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

			// Before the guest runs: its first write can come at once.
			if (how === "resumed" && hooks.holds?.()) data?.hold?.begin();
			let first: ((b: Uint8Array) => void) | null = onOutput;
			try {
				const kernel = await createKernelOn({
					defaultKernel: () => cfg.module, spawnCpu, whyNoCpus,
				}, {
					// A guest that got fewer CPUs than it was asked for keeps that number.
					...cfg.boot, ...hooks.options?.(cfg, restore !== undefined, how === "resumed" && m.ok ? m.meta.hooks : undefined), cpus: restore?.cpus ?? cpus, kernel: cfg.module, distro, disks: [...(data ? [data] : []), ...more],
					net: link as never, vsock: true, restore, log,
					...(cfg.packs?.length ? { packs: { packs: cfg.packs } } : {}),
				});
				kernel.onOutput((b) => first?.(b));
				const report: BootReport = { how, why: m.ok ? undefined : { code: m.code, detail: m.detail }, ms: performance.now() - t0, openMs, load, savedAt, page: how === "resumed" && m.ok ? m.meta.page : undefined };
				const vm = new Vm(cfg, kernel, report, log, { snap, image, data, more, link, disks, saved: how === "resumed" && m.ok ? m.meta : null, others });
				void kernel.exited.then(() => (first = null));
				if (cfg.rest) vm.fetchRest();
				hooks.started?.(vm, restore !== undefined);
				return vm;
			} catch (e) {
				const f = faultOf(e);
				// Without memory a boot does not work either, and the saved machine is good when the user has closed something.
				if (!restore || how === "resumed" && (f.code === "no-memory" || f.code === "snapshot-other-cpus")) throw e;
				// The next worker takes the save before this one, if there is one. Another fault can be one of this moment:
				// the save goes when the boot after this has shown that it runs.
				if (how === "resumed" && f.code === "snapshot-damaged") await snap.reject(loaded).catch((x) => log(`reject: ${(x as Error).message}`));
				throw new ResumeError(f, { cause: e });
			}
		});
	}

	/** Somebody uses the machine: what the guest wrote since its return goes to the disk now. */
	readonly use = (): void => this.#data?.hold?.end();
	/** No change of a disk can pass since the guest came from its save, so that save is still good. */
	get untouched(): boolean { return !!this.#data?.hold?.on && !this.#more.length && this.#isSaved(); }

	#idleMs(): number {
		const s = this.kernel.kernel.stats;
		return s.idleMs + (s.idleFrom ? performance.now() - s.idleFrom : 0);
	}

	/** Run `fn` as a session: a program of the host in the guest, which a freeze would cut off. */
	async session<T>(fn: () => Promise<T>): Promise<T> {
		this.#sessions++;
		// A stop that has begun must not catch it, and a guest that stands still goes on.
		if (this.#freezing || this.frozen) this.#need("event");
		try {
			return await fn();
		} finally {
			this.#sessions--;
			// Who ran one program often runs the next one soon.
			this.#activity.quietSince = null;
		}
	}

	/** Start the guest agent. Its first answer means that user space runs. */
	async startAgent(timeout?: number): Promise<void> {
		const { file, args } = this.#cfg.agent;
		this.#agentAt = Infinity;
		try {
			const agent = new GuestAgent(await this.kernel.spawn(file, args, { pty: false, user: "root", timeout, signal: this.#background.signal }) as never);
			// Only an answer shows that this release runs, and only then can an older save go.
			await agent.mem();
			this.agent = agent;
		} catch (e) {
			// Nobody can say what the user runs.
			this.#jobs = null;
			throw e;
		} finally { this.#agentAt = performance.now(); }
		await this.#sample();
		this.settle();
	}

	/** The time of the last start of the agent, and of a question that has no answer yet. */
	#agentAt = 0;
	#askedAt: number | null = null;

	/** This release runs: a snapshot that only another release could use has no more use. */
	settle(): void {
		if (!this.#others) return;
		this.#others = false;
		// No disk was written since that save, so it is still good for the one that can use it. A save of this release takes its place.
		const old = this.#snap.meta<SnapMeta>();
		if (old && !disksDiffer(old.disks, this.#disks)) return;
		void this.#snap.dropOthers().catch(() => {});
	}

	async #sample(): Promise<void> {
		const now = performance.now(), frames = this.#link?.frames ?? 0, idle = this.#idleMs();
		const dt = now - this.#last.t;
		if (dt >= 100) {
			this.#busy = Math.min(1, Math.max(0, 1 - (idle - this.#last.idle) / dt));
			// A slow download must count too, and a program that waits for the user sends nothing.
			const moved = frames - this.#last.frames > dt / 500;
			this.#last = { t: now, idle, frames };
			this.#activity.sample(wall(), moved, this.#busy > 0.1, this.#sessions, !!this.#mem || this.#jobs === null);
		}
		const agent = this.agent;
		if (this.frozen || this.#freezing) return;
		if (!agent) {
			// It ended, perhaps for want of memory.
			if (this.#jobs === null && now - this.#agentAt > AGENT_AGAIN) await this.startAgent().catch(() => {});
			return;
		}
		if (this.#askedAt !== null) {
			if (now - this.#askedAt > AGENT_LATE) this.#jobs = null;
			return;
		}
		this.#askedAt = now;
		try {
			const g = this.#mem = await agent.mem();
			this.#peak = Math.max(this.#peak, this.#outside(g) + g.total - g.free);
			const limit = (this.#cfg.guestCacheMiB ?? 0) * MiB;
			if (limit && g.cached > limit) await agent.dropCaches();
			if (this.#activity.quietSince === null) this.#jobs = undefined;
			if (this.#activity.quietSince === null || wall() - this.#activity.quietSince < JOBS_AFTER || this.#jobs !== undefined && now - this.#jobsAt < JOBS_EVERY) return;
			this.#jobsAt = now;
			this.#jobs = await agent.jobs();
		} catch {
			// It ended, or the guest did.
			this.agent = null;
			this.#jobs = null;
		} finally {
			this.#askedAt = null;
		}
	}

	/** Memory that the guest does not count in MemTotal: the kernel's image and its page table. */
	#outside(g: GuestMem): number {
		return this.kernel.kernel.memory.buffer.byteLength - g.total;
	}

	/** Whether a new start would resume from the snapshot file: no disk was written after it. */
	#isSaved(): boolean {
		const meta = this.#savedMeta;
		return !!meta && this.#savedId !== undefined && this.#savedId === this.#snap.current && !disksDiffer(meta.disks, this.#disks);
	}

	stats(): VmStats {
		const g = this.#mem, image = this.image?.stats() ?? null, dataBytes = this.#data?.storedBytes ?? 0;
		return {
			guest: g, peakUsed: this.#peak, needed: g ? this.#outside(g) + g.total - g.free - g.cached : this.#peak,
			wasmBytes: this.kernel.kernel.memory.buffer.byteLength,
			image, dataBytes, driveBytes: (this.#data?.driveFileBytes?.() ?? dataBytes) + (image?.storeBytes ?? 0) + this.#snap.storedBytes,
			busy: this.#busy, networkSince: this.#activity.networkSince, quietSince: this.#activity.quietSince, sessions: this.#sessions,
			saved: this.#isSaved(), fresh: this.frozen, jobs: this.#jobs, offline: this.image?.store.complete ?? true, frames: this.#link?.frames ?? 0, jitBytes: (this.kernel.stats().jit as { bytes?: number }).bytes ?? 0,
		};
	}

	/** Save the guest and hold it still. No disk changes until thaw(). */
	async freeze(signal?: AbortSignal, o: FreezeOptions = {}): Promise<FreezeReport> {
		if (this.frozen || this.#freezing) throw new CodedError("state", "the machine is frozen");
		if (o.held && this.#data?.hold?.waits) throw new CodedError("device-busy", "a change of the disk waits");
		if (o.park && !o.noJobs) await this.#mayPark(signal);
		if (this.frozen || this.#freezing) throw new CodedError("state", "the machine is frozen");
		signal?.throwIfAborted();
		const moved = () => o.idleFrames !== undefined && (this.#link?.frames ?? 0) !== o.idleFrames;
		if (o.park && moved()) throw new CodedError("save-cancelled", "network");
		if (!o.held) this.use();
		this.#freezing = true;
		this.#owner = o.park ? "park" : "call"; this.#needed = null;
		if (o.park) {
			this.#parking = new AbortController();
			signal = signal ? AbortSignal.any([signal, this.#parking.signal]) : this.#parking.signal;
		}
		try {
			const report = await this.#freeze(signal, o);
			// The guest could still transmit after the host paused delivery.
			if (o.park && (moved() || signal?.aborted)) {
				this.thaw();
				throw signal?.reason ?? new CodedError("save-cancelled", "network");
			}
			return report;
		} finally {
			this.#freezing = false;
			this.#parking = null;
		}
	}
	/** Ask the guest now: the last answer can be some seconds old. */
	async #mayPark(signal?: AbortSignal): Promise<void> {
		const agent = this.agent, jobs = agent && await waitGuest(() => agent.jobs().catch(() => undefined), signal, 1000);
		if (this.#sessions) throw new CodedError("guest-works", "a program of the page runs");
		if (!jobs) throw new CodedError("guest-works", "the guest does not say if the user has a job");
		if (jobs.length) throw new CodedError("guest-works", jobs.join(", "));
	}

	/** The page has something for the guest, and keeps it for now. */
	need(): void {
		this.#need("event");
	}

	/** Something needs the guest. A parked one goes on, and one that is being parked is not stopped. */
	#need(why: WakeReason): void {
		if (this.#owner !== "park") {
			if (!this.#needed || why === "event") this.#needed = why;
		} else if (this.#parking) this.#parking.abort(new CodedError("save-cancelled", why));
		else if (this.frozen) {
			this.thaw();
			this.onWake?.(why);
		}
	}

	/** The page ends, or it did not end after all. Until then nothing wakes a guest that stands still. */
	set ending(on: boolean) {
		if (this.#data?.hold) this.#data.hold.locked = on;
		if (!this.frozen) return;
		if (on && this.#owner === "park") this.#owner = "end";
		else if (!on && this.#owner === "end") {
			this.#owner = "park";
			if (this.#needed) this.#need(this.#needed);
		}
	}

	async #freeze(signal: AbortSignal | undefined, o: FreezeOptions): Promise<FreezeReport> {
		const t0 = performance.now();
		// Ask first because the kernel waits two seconds for a stopped program.
		const stopped = this.#cfg.savesStopped ? [] : await stoppedTasks(this.agent, this.kernel, signal);
		if (stopped.length) throw new CodedError("task-stopped", stopped.join(", "));
		// Its program stays, because a question to it would be a request in flight. A guest that does not answer is stopped too.
		const agent = this.agent;
		if (agent) await waitGuest(() => agent.idle(), signal, 200);
		await waitGuest(() => this.#clock, signal);
		for (let tries = 1; ; tries++) {
			signal?.throwIfAborted();
			try {
				await this.#link?.pause(signal, o.park ? o.idleFrames : undefined);
				return await this.#freezeOnce(t0, tries, signal, o);
			} catch (e) {
				// The save before this one is as it was.
				this.#link?.resume();
				// A request was in flight, or a task did not park: the guest needs a moment.
				// A program that did not park held the guest for 2 s, so that is tried only once more. A worker of the kernel is
				// ready some moments later.
				const { code, detail } = faultOf(e), worker = code === "task-busy" && /\bkworker\//.test(detail);
				const most = o.held && this.#data?.hold?.waits ? 1 : worker ? 4 : { "task-busy": 2, "device-busy": 5 }[code as string] ?? 1;
				if (tries < most && !signal?.aborted) {
					await new Promise((r) => setTimeout(r, o.quick ? 20 : worker ? 200 : 50 * tries));
					continue;
				}
				throw signal?.aborted && signal.reason instanceof CodedError ? signal.reason : new CodedError(code, detail, { cause: e });
			}
		}
	}

	#freezeOnce(t0: number, tries: number, signal: AbortSignal | undefined, { held = false, keepCaches = held, page, quick }: FreezeOptions): Promise<FreezeReport> {
		return new Promise((resolve, reject) => {
			let report: FreezeReport;
			this.kernel.snapshot({
				inPlace: true, dropCaches: !keepCaches, commitTimeoutMs: 120_000,
				commit: async (s, given) => {
					// The clock of the guest stands from here on, not from the end of the save.
					this.#heldAt = performance.now();
					const parkMs = performance.now() - t0;
					const { memory, freeMap, freeBytes: _, load: _l, input, ...host } = s;
					const meta: SnapMeta = {
						version: 2, kernelId: this.#cfg.kernelId, abi: this.#cfg.abi, cpus: s.cpus ?? 1, requestedCpus: this.#cfg.boot.cpus, memoryBytes: memory.byteLength,
						savedAt: Date.now(), disks: s.disks, hooks: await this.onParked?.(), host: { ...host, input: b64(input) }, page: page?.(),
					};
					const stop = signal ? AbortSignal.any([given, signal]) : given;
					await retainDiskPoints(this.#snap, this.#disks, meta, this.#log);
					const checked = meta.disks.some(d => d.point !== undefined);
					const saved = await this.#snap.save(memory, freeMap, meta, { signal: stop, closing: quick, quick: !checked && quick });
					this.#savedMeta = meta;
					this.#savedId = this.#snap.current;
					report = { ...saved, parkMs, tries };
				},
				hold: () => new Promise<"stop" | "continue" | "continue-still">((r) => {
					this.#hold = r;
					this.frozen = true;
					resolve(report);
				}),
			}).then(() => {}, reject);
		});
	}

	/** Resume the guest. Its first disk write makes the save old. */
	thaw(): void {
		if (!this.frozen) throw new CodedError("state", "the machine is not frozen");
		this.frozen = false;
		this.#activity.quietSince = null;
		this.#jobs = undefined;
		this.#jobsAt = 0;
		const still = performance.now() - this.#heldAt > STILL;
		this.#hold!(still ? "continue-still" : "continue");
		this.#hold = null;
		if (!still) return this.#link?.resume();
		// What the network brings then meets the right time.
		this.#clock = setGuestClock(this.agent, this.kernel).catch((e) => this.#log(`the clock of the guest: ${(e as Error).message}`)).then(() => this.#link?.resume());
	}

	#clock: Promise<unknown> = Promise.resolve();

	/** Whether the save that this guest came from is good, also after a power cut. */
	readonly fromGood = (): Promise<boolean> => this.#snap.prove(this.#from).then(() => true, () => false);

	/** Check the copy that will remain after the worker ends. */
	async prove(): Promise<void> {
		if (!this.frozen) throw new CodedError("state", "the machine is not frozen");
		try {
			await this.#snap.prove(this.#savedId);
		} catch (e) {
			this.#savedMeta = null;
			if (this.#owner === "end") this.#needed ??= "event";
			throw e;
		}
	}
	/** End a frozen machine once its save is durable. */
	async release(): Promise<void> {
		if (!this.frozen) throw new CodedError("state", "the machine is not frozen");
		// Nothing wakes it from now on.
		this.#owner = "call";
		await this.prove().catch((e) => {
			// The guest is the only good copy now, so it goes on, and a save after this is a new one.
			if (this.frozen) this.thaw();
			throw e;
		});
		// The guest was let go meanwhile.
		if (!this.frozen) throw new CodedError("state", "the machine is not frozen");
		// The host link holds frames for the next worker. Page input needs this guest.
		if (this.#needed === "event") {
			this.#owner = "park";
			this.#need(this.#needed);
			throw new CodedError("save-cancelled", "something needs the guest");
		}
		this.#hold!("stop");
		await this.kernel.exited;
		await this.close();
	}
	/** Close the files, so that the next worker gets them at once. */
	close(): Promise<void> {
		clearInterval(this.#tick);
		this.#background.abort();
		this.#link?.close(); this.image?.close();
		const closed = this.#snap.close();
		// A stopped kernel's SDK instance does not close disks that it did not open.
		this.#data?.close?.();
		for (const d of this.#more) d.close?.();
		return closed;
	}
}
