// SPDX-License-Identifier: 0BSD
// The controller of one machine: the start (golden, resumed or cold), the new
// identity of a copy, saves, sleep, a new release, and a new start after a
// fault. It has no text for the user, and it does not know the page: host.ts
// has what it needs of its surroundings.

import { CodedError, faultOf, type Code, type Fault } from "../../mem/src/codes.ts";
import type { Machine, MachineOptions, MachineStats } from "../../mem/src/machine.ts";
import { PROTOCOL } from "../../mem/src/protocol.ts";
import type { Differs } from "../../mem/src/guard.ts";
import { labelOf } from "../../disk/src/machine.ts";
import { BUCKET, imageDir, type Content } from "./content.ts";
import type { Extra, Note } from "./disks.ts";
import type { SaveOrder } from "./envelope.ts";
import { faults, GuestOps } from "./guest-ops.ts";
import type { Host } from "./host.ts";
import { diskRef, ramPath, type MachineRecord, type Machines } from "./machines.ts";
import type { NetOrder, NetReport } from "./net-worker.ts";
import { SavePlan, type SaveTimes } from "./saves.ts";
import { base64Bytes, contentPath, digestOf, onImage, part, type Ability, type Release, type System } from "./release.ts";
import type { StorageOrder } from "./storage.ts";
import type { Config } from "./site.ts";

/** The steps of a start, in their order. */
export type Step = "kernel" | "disk" | "memory" | "boot" | "name" | "ready";
export type SessionState = "off" | "starting" | "running" | "saving" | "asleep" | "failed" | "gone";

/** A new release must answer in this time (ms), or the machine goes back to the old one. */
export const PROVE = 5 * 60_000;

export interface SessionOptions {
	host: Host;
	machines: Machines;
	content: Content;
	record: MachineRecord;
	release: Release;
	/** The release of the site now: the machine gets its kernel at a clean restart. */
	newest?: Release | null;
	/** The page made the machine now, and it has no disk yet. */
	fresh: boolean;
	config: Config;
	page: URL;
	/** The directory of the page's own scripts. */
	base: string;
	relay: string[];
	open: (o: MachineOptions) => Promise<Machine>;
	/** What the user chose for the storage (storage-page.ts), asked at each start. Null: something waits for the user. */
	storage?: (r: MachineRecord, release: Release) => Promise<StorageOrder | null>;
	/** The text on the terminal, for each save. */
	pageState?: () => string;
	times?: Partial<SaveTimes>;
	/** Take these in place of the usual ones. For the tests. */
	machine?: Partial<MachineOptions>;
	extra?: object;
	/** Use no golden machine. */
	cold?: boolean;
	/** Fetch the rest of the image after the prompt. Default true. */
	background?: boolean;
	/** Keep a list of all reads of the image, for the build. */
	trace?: boolean;
}

/** Faults in a row, each soon after a start, before the user must decide. */
const FAULTS = 3, SOON_MS = 60_000;
const MiB = 1048576;

/**
 * Events: step (Step), progress ({done, all}), state (SessionState), output (Uint8Array), stats, net (NetReport), log (string),
 * proven (MachineRecord), storage (StorageNote), off (Code), went-back (Code), saving ({done, all}), fail (Fault).
 */
export class Session extends EventTarget {
	readonly o: SessionOptions;
	record: MachineRecord;
	release: Release;
	state: SessionState = "off";
	machine: Machine | null = null;
	net: NetReport | null = null;
	/** How the last start went, and why the saved machine was not used. */
	how: "resumed" | "booted" | "source" | null = null;
	why: Differs | null = null;
	readyMs = 0;
	/** Bytes that this session gave back. */
	givenBack = 0;
	readonly #plan: SavePlan;
	#ops: GuestOps;
	readonly #net: Worker;
	#fresh: boolean;
	#faults: number[] = [];
	#hiddenSince: number;
	/** Counts the starts and the ends of the guest. */
	#run = 0;
	/** The first worker of a start is on its way. A compaction also starts a worker, but the user does not wait for it. */
	#opening = false;
	/** The worker of this start was replaced once. */
	#lean = false;
	#typedAt = 0;
	/** The user asked for a restart: the machine starts after its power off. */
	#again = false;
	/** One operation on the machine at a time. */
	#queue: Promise<unknown> = Promise.resolve();
	#ends: (() => void)[];

	constructor(o: SessionOptions) {
		super();
		const { host } = o;
		this.o = o;
		this.record = o.record;
		this.release = o.release;
		this.#fresh = o.fresh;
		this.#plan = new SavePlan(o.times);
		this.#hiddenSince = host.view.hidden ? host.now() : 0;
		this.#ops = this.#guest();
		this.#net = host.makeWorker(new URL("net-worker.js", o.base), "net");
		this.#net.onmessage = ({ data }: MessageEvent<NetReport>) => this.#emit("net", (this.net = data));
		this.setRelay(o.relay);
		this.#ends = [host.view.onChange(this.#onView), host.every(2000, () => void this.#watch())];
	}

	#emit(type: string, detail?: unknown): void {
		this.dispatchEvent(new CustomEvent(type, { detail }));
	}

	#set(s: SessionState): void {
		if (this.state === s) return;
		this.state = s;
		this.#emit("state", s);
	}

	#live(): Machine {
		if (!this.machine) throw new CodedError("state", this.state);
		return this.machine;
	}

	/** The operations of the system of this release. */
	#guest(): GuestOps {
		return new GuestOps(this.system.agent, (file, args, timeout) => this.#live().exec({ file, args, timeout }));
	}

	#serial<T>(fn: () => Promise<T>): Promise<T> {
		const p = this.#queue.then(fn);
		this.#queue = p.catch(() => {});
		return p;
	}

	get system(): System {
		return this.release.systems[this.record.system]!;
	}
	get memoryMiB(): number {
		return this.record.memoryMiB ?? this.system.memoryMiB;
	}
	/** The user typed in this session. */
	get typed(): boolean {
		return this.#typedAt > 0;
	}

	setRelay(relay: string[]): void {
		const { relayFile, hosts = {} } = this.o.config;
		this.#net.postMessage({ t: "road", relay, file: relayFile ? new URL(relayFile, this.o.page).href : null, mirrors: hosts } satisfies NetOrder);
	}

	// --- the start -------------------------------------------------------------------

	/** Start the machine, in the way that its files allow. */
	async start(): Promise<void> {
		const t0 = this.o.host.now(), run = ++this.#run;
		this.#set("starting");
		this.#emit("step", "kernel");
		try {
			await this.#open(run);
			if (run !== this.#run) return;
			if (this.record.state !== "ready") this.record = await this.o.machines.made(this.record);
			this.readyMs = this.o.host.now() - t0;
			this.#emit("step", "ready");
			this.#set("running");
			void this.#prove(this.machine!);
		} catch (e) {
			// The guest ended during this start, and that was handled.
			if (run !== this.#run) return;
			this.#close();
			if ((this.state as SessionState) === "gone") return;
			await this.#failed(faultOf(e));
		}
	}

	/** The start did not work. A machine that tries a new release goes back to its old one. */
	async #failed(f: Fault): Promise<void> {
		this.#emit("log", `${f.code}: ${f.detail}`);
		// A disk that is in use, or no internet, says nothing about the release.
		if (this.record.previous && !["disk-in-use", "content-offline", "content-missing", "disk-full"].includes(f.code)) {
			this.record = await this.o.machines.goBack(this.record);
			this.release = await this.o.machines.release(this.record.id) ?? this.release;
			this.#emit("went-back", f.code);
			return this.start();
		}
		this.#set("failed");
		this.#emit("fail", f);
	}

	#options(module: WebAssembly.Module, codec: ArrayBuffer, storage?: StorageOrder): MachineOptions {
		const { o, record: r, release, system: p } = this, image = part(release, p.image);
		const usual = this.memoryMiB === p.memoryMiB && !o.cold, can = (a: Ability) => p.abilities.includes(a);
		const extra: Extra = {
			machine: r.id, fresh: this.#fresh, diskBytes: (r.storage?.diskGiB ?? p.diskGiB) * 2 ** 30, image, storage,
			golden: usual && p.golden ? part(release, p.golden) : null, places: o.content.places, ...o.extra,
		};
		return {
			module, codec, kernelId: p.kernel, abi: p.restoreAbi, dir: ramPath(r.id), bucket: BUCKET, mac: r.mac, extra, savesStopped: can("save-stopped"), agent: { file: p.agent.path, args: ["serve"] },
			base: new URL(contentPath(p.runtime, ""), o.page).href, netWorker: this.#net,
			image: { sha256: image.digest, size: image.bytes, dir: imageDir(image.tree ?? image.digest), hashes: image.chunks ? base64Bytes(image.chunks) : null, trace: o.trace },
			data: { name: labelOf(diskRef(r.id)) },
			boot: { memoryMiB: this.memoryMiB, cpus: p.cpus, codeCacheMiB: 9, cmdline: p.cmdline },
			view: o.host.view, makeWorker: o.host.makeWorker, pageState: o.pageState,
			// This class saves the machine, because the guest must hear of each save.
			policy: false, ...o.machine,
		};
	}

	async #open(run: number): Promise<void> {
		this.#ops = this.#guest();
		const { o, system: p, release } = this;
		if (p.protocol !== PROTOCOL) throw new CodedError(p.protocol < PROTOCOL ? "release-old" : "protocol", `the release speaks ${p.protocol}, the page ${PROTOCOL}`);
		// The first start of a copy has more important things to load.
		const golden = this.#fresh && p.golden && !o.cold, now = golden ? null : this.#packs(p);
		// The scripts of the runtime come from the kept copy, whose hash was compared.
		const own = part(release, p.runtime), [module, codec, storage] = await Promise.all([
			o.content.wasm(part(release, p.kernel)), o.content.keep(own).catch(() => {}).then(() => o.content.bytes(own, "codec.wasm")), o.storage?.(this.record, release),
		]);
		if (run !== this.#run) return;
		if (storage === null) throw new CodedError("disk-away", this.record.storage?.base?.name ?? "");
		this.#emit("step", "disk");
		let mine: Machine | null = null;
		this.#opening = true;
		try {
			const m = await o.open({ ...this.#options(module, codec, storage), onCreate: (x) => this.#listen(mine = this.machine = x) });
			if (mine !== this.machine) throw new CodedError("state", "the machine was closed during its start");
			void (now ?? this.#packs(p)).then((all) => { if (this.machine === m && all.length) m.addPacks(all); });
			const { how, why } = m.report!;
			this.how = how;
			this.why = why ?? null;
			this.#lean = how === "resumed";
			this.#fresh = false;
			if (how === "booted") this.#emit("step", "boot");
			else if (how === "source") {
				// Until the copy has its own identity, nobody uses it.
				this.#emit("step", "name");
				await this.#ops.identity(this.record.mac);
			}
		} finally {
			this.#opening = false;
		}
	}

	/** Translated code never holds up a start: the machine uses it from the moment when it is here. */
	async #packs(p: System): Promise<WebAssembly.Module[]> {
		const fits = p.packs.map((d) => part(this.release, d)).filter((x) => x.abi === p.packAbi);
		if (fits.length < p.packs.length) this.#emit("log", `packs for another kernel are left out: ${p.packs.length - fits.length}`);
		const all = await Promise.allSettled(fits.map((x) => this.o.content.wasm(x)));
		return all.flatMap((r) => (r.status === "fulfilled" ? [r.value] : (this.#emit("log", `a pack is left out: ${faultOf(r.reason).detail}`), [])));
	}

	/** Wait until the guest answers. Then the release is good for this machine, and the old one can go. */
	async #prove(m: Machine): Promise<void> {
		const { host, machines } = this.o, trial = this.record.previous !== null;
		let late: (() => void) | null = null;
		try {
			const silent = new Promise<never>((_, no) => { late = host.every(PROVE, () => no(new CodedError("guest-silent", `no answer in ${PROVE} ms`))); });
			const s = await Promise.race([m.ready.then(async () => {
				if (this.how === "resumed") await this.#ops.resume(false).catch((e) => this.#emit("log", (e as Error).message));
				return this.#ops.ready();
			}), silent]);
			if (this.machine !== m) return;
			// A service that failed is no fault of the release: the machine runs.
			if (!s.ok) this.#emit("log", `the system is not complete: ${faults(s)}`);
			if (s.cpus && s.cpus !== this.system.cpus) this.#emit("log", `fewer-cpus: ${s.cpus}, not ${this.system.cpus}`);
			this.record = await machines.proven(this.record, this.how === "resumed", { at: host.now(), kernel: s.kernel ?? null, cpus: s.cpus ?? null, memoryMiB: s.memoryMiB ?? null });
			this.#emit("proven", this.record);
			if (this.o.background !== false && this.machine === m) await m.ask("fetch-rest");
		} catch (e) {
			if (this.machine !== m) return;
			this.#emit("log", `the machine is not proven: ${faultOf(e).code}: ${faultOf(e).detail}`);
			if (!trial) return;
			this.#close();
			await this.#failed(faultOf(e));
		} finally {
			(late as (() => void) | null)?.();
		}
	}

	#listen(m: Machine): void {
		const on = (type: string, fn: (d: never) => void) => m.addEventListener(type, (e) => {
			if (this.machine === m) fn((e as CustomEvent).detail as never);
		});
		on("output", (d: Uint8Array) => this.#emit("output", d));
		on("log", (d: string) => this.#emit("log", d));
		on("stats", (d) => this.#emit("stats", d));
		on("note", (n: Note) => this.#note(n));
		on("exit", (x: { code: number; reason: string; kind: string }) => void this.#exit(x));
		on("compaction", (c: { before: number; after: number }) => {
			this.givenBack += Math.max(0, c.before - c.after);
			this.#emit("compaction", c);
		});
	}

	#note(n: Note): void {
		if (n.t === "disk" && this.#opening) this.#emit("step", n.golden ? "memory" : "boot");
		else if (n.t === "golden") this.#emit("progress", { done: n.done, all: n.all });
		else if (n.t === "image" && this.#opening) this.#emit("progress", { done: n.bytes, all: 0 });
		else if (n.t === "storage") this.#emit("storage", n);
		else if (n.t === "saving") this.#emit("saving", { done: n.done, all: n.all });
		else if (n.t === "no-golden") this.#emit("log", `the ready machine of the site is not used: ${n.why.code}: ${n.why.detail}`);
	}

	/** The guest ended by itself: turned off (0, 1), a restart (2), or a fault. */
	async #exit(x: { code: number; reason: string; kind: string }): Promise<void> {
		this.#emit("log", `the guest ended: ${x.kind} ${x.code} ${x.reason}`);
		this.#run++;
		this.#close();
		const now = this.o.host.now(), clean = x.kind === "halt";
		if (clean) await this.#renew();
		else if (this.record.previous) return this.#failed({ code: "guest-fault", detail: x.reason });
		const again = this.#again || x.code === 2;
		this.#again = false;
		if (clean && !again) {
			this.#set("off");
			return this.#emit("off", "guest-ended" satisfies Code);
		}
		if (!clean) this.#faults = [...this.#faults.filter((t) => now - t < SOON_MS), now];
		if (this.#faults.length >= FAULTS) {
			this.#set("failed");
			return this.#emit("fail", { code: "guest-fault", detail: x.reason } satisfies Fault);
		}
		this.#emit("off", (clean ? "state" : "guest-fault") satisfies Code);
		void this.start();
	}

	/** The disk is clean and nothing runs: the one moment when a machine can get a new kernel. Its image stays. */
	async #renew(): Promise<void> {
		const { newest, machines } = this.o;
		if (!newest) return;
		try {
			const next = onImage(newest, this.release, this.record.system), name = await digestOf(new TextEncoder().encode(JSON.stringify(next)));
			// Refused: this machine did not start with it.
			if (name === this.record.release || name === this.record.refused) return;
			this.record = await this.o.content.hold(() => machines.tryRelease(this.record, next));
			this.release = next;
		} catch (e) {
			this.#emit("log", `the new release waits: ${faultOf(e).detail}`);
		}
	}

	#close(): void {
		const m = this.machine;
		this.machine = null;
		m?.close();
	}

	// --- saves -----------------------------------------------------------------------

	#onView = () => {
		const { host } = this.o;
		if (host.view.hidden) {
			this.#hiddenSince = host.now();
			// The tab can end now without another word.
			if (this.state === "running") void this.machine?.sync().catch(() => {});
		} else {
			this.#hiddenSince = 0;
			if (this.state === "asleep") void this.wake();
		}
	};

	/** A quiet guest: put it to sleep if nobody saw it for long, or save it while it goes on. */
	async #watch(): Promise<void> {
		const m = this.machine;
		// A guest that works is not stopped, and one operation at a time is enough.
		if (!m || this.state !== "running" || m.state !== "running" || !this.system.abilities.includes("save")) return;
		const s = await m.refresh().catch(() => null) as MachineStats | null, now = this.o.host.now();
		if (!s || this.machine !== m || this.state !== "running") return;
		const step = this.#plan.next({ now, hiddenSince: this.#hiddenSince, typedAt: this.#typedAt, stats: s });
		if (step === "sleep") {
			await this.sleep().catch((e) => this.#emit("log", `sleep: ${(e as Error).message}`));
			if (!this.o.host.view.hidden) void this.wake();
		} else if (step) {
			this.#plan.wrote(await this.keep(step === "renew").catch((e) => (this.#emit("log", `keep: ${(e as Error).message}`), null)));
		}
	}

	/**
	 * Save the machine and let it go on, so that a tab that ends without a word
	 * comes back with its programs. The save is good until the guest writes to
	 * its disk. `renew`: another worker goes on with it, and that gives back
	 * all memory that the guest does not use. The first save after a start does
	 * this too, for what the start left behind. The result is the bytes that it wrote.
	 */
	keep(renew = false): Promise<number> {
		return this.#serial(async () => {
			const m = this.#live(), t0 = this.o.host.now();
			if (this.state !== "running") throw new CodedError("state", this.state);
			renew ||= !this.#lean;
			await this.#ops.checkpoint();
			const { bytes } = renew ? (await m.compact()).freeze : await m.freeze();
			if (!renew) await m.resume();
			this.#lean ||= renew;
			this.#emit("log", `kept${renew ? " with a new worker" : ""}: ${(bytes / 1e6).toFixed(0)} MB in ${this.o.host.now() - t0} ms`);
			return bytes;
		});
	}

	/**
	 * Save the machine so that the next visit goes on from here. It resolves
	 * when nothing has written to the disk for `calm` ms after the save. A guest
	 * that writes all the time makes it reject after `tries` saves.
	 */
	async secure(calm = 1500, tries = 5): Promise<void> {
		for (let i = 0; i < tries; i++) {
			this.#plan.wrote(await this.keep());
			await new Promise((r) => setTimeout(r, calm));
			if ((await this.#live().refresh()).saved) return;
		}
		throw new CodedError("snapshot-old", `the guest wrote to its disk after each of ${tries} saves`);
	}

	/** Save the machine and give its memory back. If it cannot be saved, it runs on and this rejects. */
	sleep(): Promise<void> {
		return this.#serial(async () => {
			const m = this.#live();
			if (this.state !== "running") throw new CodedError("state", this.state);
			this.#set("saving");
			let ready = false;
			try {
					await this.#ops.suspend();
				ready = true;
				await m.suspend();
				this.#set("asleep");
			} catch (e) {
				if (this.machine === m) this.#set("running");
				if (ready) await this.#ops.resume(true).catch((x) => this.#emit("log", (x as Error).message));
				throw e;
			}
		});
	}

	/** Go on after sleep(). The network of the page is the same one, so connections can go on. */
	wake(): Promise<void> {
		return this.#serial(async () => {
			const m = this.machine;
			if (!m || this.state !== "asleep") return;
			this.#set("starting");
			try {
				await m.resume();
				if (this.machine !== m) return;
				this.#set("running");
				await m.ready;
				await this.#ops.resume(true).catch((e) => this.#emit("log", (e as Error).message));
			} catch (e) {
				if (this.machine !== m) return;
				this.#close();
				await this.#failed(faultOf(e));
			}
		});
	}

	/**
	 * The page ends. If the last save is not as new as the guest, one is made
	 * now, in the time that a browser gives a page for its end. If that is too
	 * short, the next visit is a start from the disk.
	 */
	saveNow(ms: number): boolean {
		return !!this.machine && ["running", "saving"].includes(this.state) && this.system.abilities.includes("save") && this.machine.saveNow(ms);
	}

	/** Write the machine to a file, while it runs. */
	async saveTo(o: SaveOrder): Promise<void> {
		await this.#live().sync().catch(() => {});
		await this.#live().ask("save-to", o);
	}

	// --- orders of the user --------------------------------------------------------------

	write(data: string): void {
		this.#typedAt = this.o.host.now();
		if (this.state === "asleep") void this.wake();
		this.machine?.write(data);
	}

	/** Change the record of the machine. */
	async change(c: Partial<Pick<MachineRecord, "storage" | "memoryMiB">>): Promise<void> {
		await this.o.machines.save(this.record = { ...this.record, ...c });
	}

	/** An operation of the worker that this class does not know (disks.ts). */
	ask(op: string, arg?: unknown): Promise<unknown> {
		return this.#live().ask(op, arg);
	}

	/** Stop as a real PC does: the programs end, and the disk is clean. */
	async powerOff(): Promise<void> {
		await this.#ops.stop();
	}

	/** Start again as a real PC does, with another size of memory if it is given. */
	async restart(memoryMiB?: number | null): Promise<void> {
		if (memoryMiB !== undefined) await this.o.machines.save(this.record = { ...this.record, memoryMiB });
		this.#again = true;
		await this.#ops.stop().catch((e) => {
			this.#again = false;
			throw e;
		});
	}

	/** Save the machine for another tab, and end this session. It ends also when the save does not work. */
	async leave(): Promise<void> {
		try {
			// A save that runs now.
			await this.#queue;
			if (this.state === "running") await this.sleep().catch(() => this.machine?.sync());
		} catch (e) {
			this.#emit("log", `leave: ${(e as Error).message}`);
		} finally {
			this.end();
		}
	}

	/** End at once: another tab has the files, or the page erases them. */
	end(): void {
		this.#run++;
		this.#close();
		for (const f of this.#ends.splice(0)) f();
		this.#net.terminate();
		this.#set("gone");
	}
}
