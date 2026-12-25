// SPDX-License-Identifier: 0BSD
// The controller of one machine: the start (golden, resumed or cold), the new
// identity of a copy, saves, sleep, a new release, and a new start after a
// fault. It has no text for the user, and it does not know the page: host.ts
// has what it needs of its surroundings.

import { CodedError, faultOf, type Code, type Fault } from "../../mem/src/codes.ts";
import type { Machine } from "../../mem/src/machine.ts";
import { PROTOCOL } from "../../mem/src/protocol.ts";
import type { Differs } from "../../mem/src/guard.ts";
import type { Note } from "./disks.ts";
import type { SaveOrder } from "./envelope.ts";
import { faults, GuestOps, type Answer } from "./guest-ops.ts";
import { loadPacks, openMachine } from "./machine-options.ts";
import type { MachineRecord } from "./machines.ts";
import type { NetOrder, NetReport } from "./net-worker.ts";
import { afterStart, closing, NOT_THE_RELEASE, proofOf, restOf } from "./proof.ts";
import { RecordKeeper } from "./record.ts";
import { Saver } from "./saver.ts";
import type { SessionOptions, SessionState } from "./session-options.ts";
import { part, type Release, type System } from "./release.ts";

export type { SessionOptions, SessionState, Step } from "./session-options.ts";

/** Faults in a row, each soon after a start, before the user must decide. */
const FAULTS = 3, SOON_MS = 60_000;

/** Events: step (Step), progress ({done, all}), state (SessionState), output (Uint8Array), stats, net (NetReport), log (string),
 * boot-checked, proven (MachineRecord), off (Code), went-back (Code), saving ({done, all}), storage (StorageNote), fail (Fault). */
export class Session extends EventTarget {
	readonly o: SessionOptions;
	readonly #record: RecordKeeper;
	release: Release;
	state: SessionState = "off";
	machine: Machine | null = null;
	net: NetReport | null = null;
	/** How the last start went, why the saved machine was not used, and which features it goes without (without.ts). */
	how: "resumed" | "booted" | "source" | null = null;
	why: Differs | null = null;
	without: string[] = [];
	readyMs = 0;
	/** Bytes that this session gave back. */
	givenBack = 0;
	readonly #saver: Saver;
	#ops: GuestOps;
	readonly #net: Worker;
	#fresh: boolean;
	#faults: number[] = [];
	/** Counts the starts and the ends of the guest. */
	#run = 0;
	/** The first worker of a start is on its way. A compaction also starts a worker, but the user does not wait for it. */
	#opening = false;
	/** The user asked for a restart: the machine starts after its power off. */
	#again = false;
	/** Another tab gets the machine: nothing wakes it here. */
	#leaving = false;
	/** One operation on the machine at a time. */
	#queue: Promise<unknown> = Promise.resolve();
	#closed = closing();
	#ends: (() => void)[];
	#rest: () => Promise<void> = async () => {};

	constructor(o: SessionOptions) {
		super();
		const { host } = o;
		this.o = o;
		this.#record = new RecordKeeper(o.record);
		this.release = o.release;
		this.#fresh = o.fresh;
		const me = this;
		this.#saver = new Saver({
			host, get machine() { return me.machine; }, get state() { return me.state; }, get ops() { return me.#ops; },
			serial: (fn) => this.#serial(fn), log: (line) => this.#emit("log", line),
		}, o.times);
		this.#ops = this.#guest();
		this.#net = host.makeWorker(new URL("net-worker.js", o.base), "net");
		this.#net.onmessage = ({ data }: MessageEvent<NetReport>) => this.#emit("net", (this.net = data));
		this.setRelay(o.relay);
		this.#ends = [host.view.onChange(this.#onView), host.every(500, () => void this.#watch())];
	}

	#emit(type: string, detail?: unknown): void {
		// What an ended session still finishes is of no interest to anybody.
		if (this.#gone() && type !== "state") return;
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
		return new GuestOps(this.system.agent, (file, args, timeout, look) => this.#live().exec({ file, args, timeout, look }));
	}

	#serial<T>(fn: () => Promise<T>): Promise<T> {
		const p = this.#queue.then(() => Promise.race([fn(), this.#closed.promise]));
		this.#queue = p.catch(() => {});
		return p;
	}

	get record(): MachineRecord { return this.#record.now; }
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
		return this.#saver.used;
	}
	/** Something here is only in the memory of the guest: what the user typed, or a program that goes on by itself. */
	get unsaved(): boolean {
		return !!this.machine && !(this.state === "starting" && this.#fresh) && this.state !== "asleep" && this.system.abilities.includes("save") && (this.#saver.unsavedInput || this.machine.state !== "parked");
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
			// This page speaks another protocol than the kernel worker of the machine. The machine keeps its image and its disk, and starts with the new one.
			if (this.system.protocol !== PROTOCOL) {
				if (!this.o.newest) throw new CodedError("content-offline", "the machine needs the new release, and the site did not answer");
				await this.#renew();
			}
			if (run !== this.#run) return;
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
		if (p.protocol !== PROTOCOL) throw new CodedError("protocol", `the release speaks ${p.protocol}, the page ${PROTOCOL}`);
		// The first start of a copy has more important things to load.
		const packs = () => loadPacks(this.o.content, this.release, this.system, (l) => this.#emit("log", l)), golden = this.#fresh && p.golden && !o.cold, now = golden ? null : packs();
		const own = part(release, p.runtime), [module, codec, storage] = await Promise.all([
			o.content.wasm(part(release, p.kernel)),
			o.content.keep(own).catch(() => {}).then(() => o.content.bytes(own, "codec.wasm")),
			o.storage?.(this.record, release),
		]);
		if (run !== this.#run) return;
		this.#emit("step", "disk");
		let mine: Machine | null = null;
		this.#opening = true;
		try {
			const { m, without } = await openMachine({ o, record: this.record, release, memoryMiB: this.memoryMiB, fresh: this.#fresh, net: this.#net, module, codec, storage }, (x) => {
				if (run !== this.#run) throw new CodedError("state", "the session ended during its start");
				this.#listen(mine = this.machine = x);
				if (o.background !== false) this.#rest = restOf(o.host, x, () => this.machine === x, (l) => this.#emit("log", l));
			}, (l) => this.#emit("log", l));
			if (mine !== this.machine) throw new CodedError("state", "the machine was closed during its start");
			void (now ?? packs()).then((all) => { if (this.machine === m && all.length) m.addPacks(all); });
			const { how, why = null } = m.report!;
			Object.assign(this, { how, why, without });
			this.#saver.started();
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

	/** Wait until the guest answers. Then the release is good for this machine, and the old one can go. */
	async #prove(m: Machine): Promise<void> {
		const { host } = this.o, trial = this.record.previous !== null, here = () => this.machine === m;
		let s: Answer;
		try {
			s = await proofOf(host, m, m.ready.then(async () => {
				const back = this.how === "resumed" ? await this.#serial(() => this.#ops.resume()).catch((e) => void this.#emit("log", (e as Error).message)) : undefined;
				if (back?.ended) this.#emit("log", `connections of the page before that ended: ${back.ended}`);
				// This release ran here before, and Linux has answered. The longer question would keep it busy just before its first save.
				return this.#saver.ready(back && !trial ? Promise.resolve(back) : this.#ops.ready());
			}));
		} catch (e) {
			if (!here()) return;
			this.#emit("log", `the machine is not proven: ${faultOf(e).code}: ${faultOf(e).detail}`);
			// Without the network the new release showed nothing, good or bad. It stays on trial.
			if (!trial || (m.stats?.image?.stuckMs ?? 0) > 0) return this.#rest();
			this.#close();
			return this.#failed(faultOf(e));
		} finally {
			if (here()) this.#emit("boot-checked");
		}
		if (!here()) return;
		// A service that failed is no fault of the release: the machine runs.
		if (!s.ok) this.#emit("log", `the system is not complete: ${faults(s)}`);
		if (s.cpus && s.cpus !== this.system.cpus) this.#emit("log", `fewer-cpus: ${s.cpus}, not ${this.system.cpus}`);
		await this.#proven(m, s);
		await this.#rest();
	}

	/** Linux runs, and the user works. So a drive that is full now is no reason to go back: the note waits. */
	async #proven(m: Machine, s: Answer): Promise<void> {
		const { host, machines } = this.o, at = host.now(), was = this.how === "resumed" ? this.record.started : null;
		try {
			await this.#record.change((r) => machines.proven(r, this.how === "resumed", { at, kernel: s.kernel ?? was?.kernel ?? null, cpus: s.cpus ?? was?.cpus ?? null, memoryMiB: s.memoryMiB ?? was?.memoryMiB ?? null }));
			this.#emit("proven", this.record);
		} catch (e) {
			if (this.machine !== m) return;
			this.#emit("log", `the record waits: ${faultOf(e).detail}`);
			const again = host.every(60_000, () => {
				again(); if (this.machine === m) void this.#proven(m, s);
			});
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
		on("wake", (why: string) => this.#saver.woke(m, why));
		on("exit", (x: { code: number; reason: string; kind: string }) => void this.#exit(x));
		on("compaction", (c: { before: number; after: number }) => {
			this.givenBack += Math.max(0, c.before - c.after);
			this.#emit("compaction", c);
		});
	}

	#note(n: Note): void {
		if (n.t === "disk" && this.#opening) this.#emit("step", n.golden ? "memory" : "boot");
		else if (n.t === "golden") this.#emit("progress", { done: n.done, all: n.all });
		else if (n.t === "layer") this.#emit("layer", n);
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
		if (clean) await this.o.machines.dropMemory(this.record.id).catch((e) => this.#emit("log", `the saved memory stays: ${faultOf(e).detail}`)).then(() => this.#renew());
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
		const { hidden } = this.o.host.view;
		this.#saver.look(hidden);
		if (hidden) return;
		// The PC can have slept: old connections to a relay are looked at now.
		this.#net.postMessage({ t: "wake" } satisfies NetOrder);
		void this.wake();
	};

	/** Save a quiet guest, and put it to sleep if nobody saw it for long. */
	async #watch(): Promise<void> {
		if (this.o.auto === false || !this.system.abilities.includes("save") || await this.#saver.watch() !== "sleep") return;
		await this.sleep().catch((e) => this.#emit("log", `sleep: ${(e as Error).message}`));
		if (!this.o.host.view.hidden) void this.wake();
	}

	/** Save the machine; then it stands still until something needs it (saver.ts). */
	keep(step?: Parameters<Saver["keep"]>[0]): Promise<number> {
		return this.#saver.keep(step);
	}
	/** Save the machine, and see that the save stays good (saver.ts). */
	secure(calm?: number, tries?: number): Promise<void> {
		return this.#saver.secure(calm, tries);
	}

	/** Save the machine and give its memory back. If it cannot be saved, it runs on and this rejects. */
	sleep(tries = 5): Promise<void> {
		return this.#sleep().catch(async (e) => {
			// Something needed Linux in this moment. The next one is as good.
			if (faultOf(e).code !== "save-cancelled" || tries < 2) throw e;
			await new Promise((next) => setTimeout(next, 200));
			return this.sleep(tries - 1);
		});
	}
	#sleep(): Promise<void> {
		return this.#serial(async () => {
			const m = this.#live();
			if (this.state !== "running") throw new CodedError("state", this.state);
			if (!this.system.abilities.includes("save")) throw new CodedError("guest-refused", "this system cannot be saved");
			this.#set("saving");
			let ready = false;
			try {
				// A parked machine is saved already, and the guest does not wake for this.
				if (m.state !== "parked") {
					await this.#ops.suspend();
					ready = true;
				}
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

	/** The page ends: a save is made now, in the time that a browser gives a page for its end. If that is too short, the next visit is a start from the disk. */
	saveNow(ms: number): boolean {
		// Its owner saves it, or it is not worth a save: nobody has to wait.
		if (this.o.auto === false) return true;
		// Also while it opens or wakes, but the first start of a machine has nothing to save yet.
		return !!this.machine && !(this.#fresh && this.state === "starting") && this.system.abilities.includes("save") && this.machine.saveNow(ms);
	}

	/** Write the machine to a file, while it runs. False: the guest could not write its newest changes to its disk first. A drive with a fault needs the file most. */
	saveTo(o: SaveOrder): Promise<boolean> {
		return this.#saver.during(async () => {
			const m = this.#live(), synced = await m.sync().catch((e) => (this.#emit("log", `sync: ${(e as Error).message}`), false));
			return this.work("save-to", o).then(() => synced);
		});
	}

	readonly work = (op: string, arg: unknown): Promise<unknown> => this.#serial(() => this.#live().ask(op, arg));

	// --- orders of the user --------------------------------------------------------------

	/** The user did something that does not go through write(), for example in a desktop. */
	touched(): void {
		this.#saver.typed();
		this.machine?.use();
	}

	write(data: string): void {
		this.touched();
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
		// A start that is on its way: what it goes on from comes only when it runs.
		if (!lose) await afterStart(this);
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
