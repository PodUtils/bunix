// SPDX-License-Identifier: 0BSD
// The controller of one machine: the start (golden, resumed or cold), the new
// identity of a copy, saves, sleep, a new release, and a new start after a
// fault. It has no text for the user, and it does not know the page: host.ts
// has what it needs of its surroundings.

import { CodedError, faultOf, type Code, type Fault } from "../../mem/src/codes.ts";
import type { Machine, MachineStats } from "../../mem/src/machine.ts";
import { PROTOCOL } from "../../mem/src/protocol.ts";
import type { Differs } from "../../mem/src/guard.ts";
import type { Note } from "./disks.ts";
import type { SaveOrder } from "./envelope.ts";
import { faults, GuestOps } from "./guest-ops.ts";
import { loadPacks, machineOptions } from "./machine-options.ts";
import type { MachineRecord } from "./machines.ts";
import type { NetOrder, NetReport } from "./net-worker.ts";
import { RecordKeeper } from "./record.ts";
import { SavePlan } from "./saves.ts";
import type { SessionOptions, SessionState, Step } from "./session-options.ts";
import { part, type Release, type System } from "./release.ts";

export type { SessionOptions, SessionState, Step } from "./session-options.ts";

/** A new release must answer in this time (ms), or the machine goes back to the old one. */
export const PROVE = 5 * 60_000;

/** Faults in a row, each soon after a start, before the user must decide. */
const FAULTS = 3, SOON_MS = 60_000;
/** These say nothing about the release that the machine tries. */
const NOT_THE_RELEASE: Code[] = ["disk-in-use", "content-offline", "content-missing", "disk-full", "no-memory"];

/** Rejects when a machine closes: then no operation on it gets an answer. */
function closing(): PromiseWithResolvers<never> {
	const c = Promise.withResolvers<never>();
	c.promise.catch(() => {});
	return c;
}

/**
 * Events: step (Step), progress ({done, all}), state (SessionState), output (Uint8Array), stats, net (NetReport), log (string),
 * proven (MachineRecord), storage (StorageNote), off (Code), went-back (Code), saving ({done, all}), fail (Fault).
 */
export class Session extends EventTarget {
	readonly o: SessionOptions;
	readonly #record: RecordKeeper;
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
	/** Another tab gets the machine: nothing wakes it here. */
	#leaving = false;
	/** One operation on the machine at a time. */
	#queue: Promise<unknown> = Promise.resolve();
	#closed = closing();
	#ends: (() => void)[];

	constructor(o: SessionOptions) {
		super();
		const { host } = o;
		this.o = o;
		this.#record = new RecordKeeper(o.record);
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
		if (this.state === s || this.#gone()) return;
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
		const p = this.#queue.then(() => Promise.race([fn(), this.#closed.promise]));
		this.#queue = p.catch(() => {});
		return p;
	}

	get record(): MachineRecord {
		return this.#record.now;
	}
	/** Change settings of the machine. An ended session refuses it. */
	async set(change: Partial<MachineRecord>): Promise<void> {
		await this.#record.change((r) => this.o.machines.change(r, change));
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
		// After end() nothing starts here again, whatever was on its way.
		if (this.#gone()) return;
		const t0 = this.o.host.now(), run = ++this.#run;
		this.#set("starting");
		this.#emit("step", "kernel");
		try {
			await this.#open(run);
			if (run !== this.#run) return;
			if (this.record.state !== "ready") await this.#record.change((r) => this.o.machines.made(r));
			if (run !== this.#run) return;
			this.readyMs = this.o.host.now() - t0;
			this.#emit("step", "ready");
			this.#set("running");
			void this.#prove(this.machine!);
		} catch (e) {
			// The guest ended during this start, and that was handled.
			if (run !== this.#run) return;
			this.#close();
			await this.#failed(faultOf(e));
		}
	}

	/** Another tab has the files, or the page erased them. */
	#gone = (): boolean => this.state === "gone";

	/** The start did not work. A machine that tries a new release goes back to its old one. */
	async #failed(f: Fault): Promise<void> {
		this.#emit("log", `${f.code}: ${f.detail}`);
		if (this.record.previous && !NOT_THE_RELEASE.includes(f.code)) {
			const { machines } = this.o, bad = this.record.release, back = await this.#record.change((r) => machines.goBack(r)).catch((e) => (this.#emit("log", `no way back: ${faultOf(e).detail}`), false));
			const old = back && this.record.release !== bad && await machines.release(this.record.id).catch(() => null);
			if (this.#gone()) return;
			if (old) {
				this.release = old;
				this.#emit("went-back", f.code);
				return this.start();
			}
		}
		if (this.#gone()) return;
		this.#set("failed");
		this.#emit("fail", f);
	}

	async #open(run: number): Promise<void> {
		this.#ops = this.#guest();
		const { o, system: p, release } = this;
		if (p.protocol !== PROTOCOL) throw new CodedError(p.protocol < PROTOCOL ? "release-old" : "protocol", `the release speaks ${p.protocol}, the page ${PROTOCOL}`);
		// The first start of a copy has more important things to load.
		const golden = this.#fresh && p.golden && !o.cold, now = golden ? null : this.#packs();
		// The scripts of the runtime come from the kept copy, whose hash was compared.
		const own = part(release, p.runtime), [module, codec, storage] = await Promise.all([o.content.wasm(part(release, p.kernel)), o.content.keep(own).catch(() => {}).then(() => o.content.bytes(own, "codec.wasm")), o.storage?.(this.record, release)]);
		if (run !== this.#run) return;
		this.#emit("step", "disk");
		let mine: Machine | null = null;
		this.#opening = true;
		try {
			const m = await o.open({ ...machineOptions({ o, record: this.record, release, memoryMiB: this.memoryMiB, fresh: this.#fresh, net: this.#net, module, codec, storage }), onCreate: (x) => this.#listen(mine = this.machine = x) });
			if (mine !== this.machine) throw new CodedError("state", "the machine was closed during its start");
			void (now ?? this.#packs()).then((all) => { if (this.machine === m && all.length) m.addPacks(all); });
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

	#packs(): Promise<WebAssembly.Module[]> {
		return loadPacks(this.o.content, this.release, this.system, (l) => this.#emit("log", l));
	}

	/** Wait until the guest answers. Then the release is good for this machine, and the old one can go. */
	async #prove(m: Machine): Promise<void> {
		const { host, machines } = this.o, trial = this.record.previous !== null;
		let late: (() => void) | null = null;
		try {
			const silent = new Promise<never>((_, no) => { late = host.every(PROVE, () => no(new CodedError("guest-silent", `no answer in ${PROVE} ms`))); });
			const s = await Promise.race([m.ready.then(async () => {
				if (this.how === "resumed") await this.#serial(() => this.#ops.resume()).catch((e) => this.#emit("log", (e as Error).message));
				return this.#ops.ready();
			}), silent]);
			if (this.machine !== m) return;
			// A service that failed is no fault of the release: the machine runs.
			if (!s.ok) this.#emit("log", `the system is not complete: ${faults(s)}`);
			if (s.cpus && s.cpus !== this.system.cpus) this.#emit("log", `fewer-cpus: ${s.cpus}, not ${this.system.cpus}`);
			await this.#record.change((r) => machines.proven(r, this.how === "resumed", { at: host.now(), kernel: s.kernel ?? null, cpus: s.cpus ?? null, memoryMiB: s.memoryMiB ?? null }));
			this.#emit("proven", this.record);
			if (this.o.background !== false && this.machine === m) await m.fetchRest();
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
		if (this.#gone()) return;
		if (!clean && this.record.previous) return this.#failed({ code: "guest-fault", detail: x.reason });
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

	/** The disk is clean and nothing runs: the one moment for a new release. */
	async #renew(): Promise<void> {
		const { newest, machines, content } = this.o;
		if (newest) this.release = await this.#record.renew(newest, this.release, machines, (fn) => content.hold(fn)).catch((e) => (this.#emit("log", `the new release waits: ${faultOf(e).detail}`), null)) ?? this.release;
	}

	#close(): void {
		const m = this.machine, c = this.#closed;
		if (!m) return;
		this.machine = null;
		this.#closed = closing();
		m.close();
		c.reject(new CodedError("state", "the machine was closed"));
	}

	// --- saves -----------------------------------------------------------------------

	#onView = () => {
		const { host } = this.o;
		if (host.view.hidden) {
			this.#hiddenSince = host.now();
			// The tab can end now without another word. A good save stays good only while nothing writes to the disk.
			if (this.state === "running" && !this.machine?.stats?.saved) void this.machine?.sync().catch(() => {});
		} else {
			this.#hiddenSince = 0;
			void this.wake();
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
			if (!this.system.abilities.includes("save")) throw new CodedError("guest-refused", "this system cannot be saved");
			this.#set("saving");
			let ready = false;
			try {
				await this.#ops.suspend();
				ready = true;
				await m.suspend();
				this.#set("asleep");
			} catch (e) {
				if (this.machine === m) this.#set("running");
				if (ready) await this.#ops.resume().catch((x) => this.#emit("log", (x as Error).message));
				throw e;
			}
		});
	}

	/** Go on after sleep(). The network of the page is the same one, so connections can go on. It never rejects: a fault is an event. */
	wake(): Promise<void> {
		return this.#leaving || this.state !== "asleep" && this.state !== "saving" ? Promise.resolve() : this.#serial(async () => {
			const m = this.machine;
			if (!m || this.#leaving || this.state !== "asleep") return;
			this.#set("starting");
			try {
				await m.resume();
				if (this.machine !== m) return;
				this.#set("running");
				await m.ready;
				await this.#ops.resume().catch((e) => this.#emit("log", (e as Error).message));
			} catch (e) {
				if (this.machine !== m) return;
				this.#close();
				await this.#failed(faultOf(e));
			}
		}).catch(() => {});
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
		// A file without the newest work would not be what the page then calls saved.
		await this.#live().sync();
		await this.work("save-to", o);
	}

	/** A long operation of the worker. No save of the machine comes between, because after it another worker can go on. */
	readonly work = (op: string, arg: unknown): Promise<unknown> => this.#serial(() => this.#live().ask(op, arg));

	// --- orders of the user --------------------------------------------------------------

	write(data: string): void {
		this.#typedAt = this.o.host.now();
		void this.wake();
		this.machine?.write(data);
	}

	/** Stop as a real PC does: the programs end, and the disk is clean. */
	async powerOff(): Promise<void> {
		const run = this.#run;
		await this.#serial(() => this.#ops.stop()).catch((e) => {
			// The guest has ended: that is what the user wanted.
			if (run === this.#run) throw e;
		});
	}

	/** Start again as a real PC does, with another size of memory if it is given. */
	async restart(memoryMiB?: number | null): Promise<void> {
		if (memoryMiB !== undefined) await this.set({ memoryMiB });
		this.#again = true;
		await this.powerOff().catch((e) => {
			this.#again = false;
			throw e;
		});
	}

	/**
	 * Save the machine for another tab, and end this session. If it cannot be
	 * saved, it runs on here and this rejects: its programs are only in this
	 * tab. `lose`: the user knows that, and it ends in any case.
	 */
	async leave(lose = false): Promise<void> {
		this.#leaving = true;
		// A save that runs now.
		await this.#queue;
		// Without a machine the guest has just ended, and there is nothing to save.
		if (this.machine && this.state === "running") try {
			await this.sleep();
		} catch (e) {
			this.#emit("log", `leave: ${(e as Error).message}`);
			if (this.machine && this.state === "running" && !lose) {
				this.#leaving = false;
				throw e;
			}
			await this.machine?.sync().catch((x) => this.#emit("log", `leave: ${(x as Error).message}`));
		}
		await this.end();
	}

	/** End at once: another tab has the files, or the page erases them. It resolves when no write to the record is on its way. */
	end(): Promise<void> {
		this.#run++;
		this.#close();
		for (const f of this.#ends.splice(0)) f();
		this.#net.terminate();
		this.#set("gone");
		return this.#record.end();
	}
}
