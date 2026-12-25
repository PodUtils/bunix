// SPDX-License-Identifier: 0BSD
// The page's side: one machine whose kernel worker comes and goes.
//
//   off -> starting -> running -> freezing -> frozen -> suspended -> starting
//                         ^          |          |
//                         +--failed--+--thaw()--+
//                         ^          |
//                         +--parked--+
//
// running    the guest runs.
// freezing   the guest is parked, and its memory goes to the snapshot file.
// frozen     the snapshot is on disk and matches the disks. The guest is still
//            in RAM, but no guest code runs. thaw() lets it go on (the
//            snapshot is stale at its first disk write). release() ends it.
// parked     as frozen, but the guest goes on by itself when something needs
//            it: input, an order of the page, a frame from the network. This
//            is the usual state of a machine that nobody uses.
// suspended  only the files are there. resume() makes a new worker from them.
// off        the guest ended (power off, panic), or it was never started.
//
// compact() is freeze, release and resume. It gives back all memory that the
// guest does not use, because it ends the worker that holds it.

import { loadKernelModule } from "unkernel-sdk/core/load.ts";
import { decide, DEFAULT_POLICY, type PolicyOptions } from "./policy.ts";
import { asError, CodedError, type Fault } from "./codes.ts";
import type { Compaction, MachineOptions, MachineStats, State } from "./machine-types.ts";
import { FAILED, OLDER, PROTOCOL, SAVED, WRITTEN } from "./protocol.ts";
import { documentView, type View } from "./view.ts";
import type { FromVm, PageNote, Program, ToVm } from "./serve-vm.ts";
import type { BootReport, FreezeReport, VmConfig, VmStats } from "./vm.ts";

export { documentView, type View };
export type * from "./machine-types.ts";

/** A page that runs its timers this long (ms) after saveNow() did not end. */
const STILL_HERE = 5000;

/** Events: state (State), output (Uint8Array), stats (MachineStats), compaction (Compaction), wake (WakeReason, a parked machine goes on by itself), log (string), note (from a hook of the worker), exit. */
export class Machine extends EventTarget {
	state: State = "off";
	/** The last boot or resume. */
	report: BootReport | null = null;
	stats: MachineStats | null = null;
	lastCompaction: Compaction | null = null; compactions = 0;
	policy: PolicyOptions | null;
	#cfg: VmConfig; #opts: MachineOptions;
	#worker: Worker | null = null;
	/** Bytes of the console that came from this worker. */
	#seen = 0;
	#net: Worker | null = null; #id = 0;
	#calls = new Map<number, { resolve: (v: never) => void; reject: (e: Error) => void }>();
	/** Ends what waits for the first messages of the worker. */
	#giveUp: ((why: Fault) => void) | null = null;
	#closed = false; #used = false; #renews = false;
	/** 1 while the page ends. The worker sees it at once, also when this thread stands still. */
	#closing = globalThis.crossOriginIsolated ? new Int32Array(new SharedArrayBuffer(4)) : null;
	#timer: ReturnType<typeof setInterval>;
	/** The time of the last boot, resume or failed freeze. */
	#lastAt = 0;
	/** Input that came while no guest could take it. */
	#input: Uint8Array[] = [];
	/** One change of state at a time. */
	#queue: Promise<unknown> = Promise.resolve(); #user: Promise<void> = Promise.resolve();
	#hiddenSince = Date.now();
	/** The policy suspended the machine, so it wakes up when the page is visible again. */
	#asleep = false;
	readonly #view: View; #unwatch: () => void;
	#onVisibility = () => {
		if (this.#view.hidden) this.#hiddenSince = Date.now();
		else if (this.#asleep) void this.resume().catch((e) => this.#emit("log", String(e)));
		void this.#policyTick();
	};

	private constructor(opts: MachineOptions, cfg: VmConfig) {
		super();
		this.#opts = opts;
		this.#cfg = cfg;
		this.#view = opts.view ?? documentView();
		this.policy = opts.policy === false ? null : { ...DEFAULT_POLICY, ...opts.policy };
		if (opts.wisp || opts.netWorker) {
			this.#net = typeof opts.netWorker === "object" ? opts.netWorker : this.#make(opts.netWorker ?? "net-worker.js", "net");
			this.#net.postMessage({ t: "open", wisp: opts.wisp, mac: cfg.mac ?? "52:54:00:12:34:56" });
		}
		this.#timer = setInterval(() => void this.#policyTick(), opts.everyMs ?? 2000);
		this.#unwatch = this.#view.onChange(this.#onVisibility);
	}

	/** Load the kernel and start the machine: from its snapshot if that matches, else with a cold boot. */
	static async open(opts: MachineOptions): Promise<Machine> {
		const base = opts.base ?? import.meta.url;
		const [module, codec] = await Promise.all([
			// The kernel for more than one CPU is derived from the same file.
			opts.module ?? loadKernelModule(opts.kernelUrl ?? new URL("unkernel.wasm", base), { smp: (opts.boot.cpus ?? 1) > 1 }),
			opts.codec ?? fetch(new URL("codec.wasm", base)).then((r) => r.arrayBuffer()),
		]);
		const { kernelId, abi, dir, bucket, image, layers, layerMs, data, mac, boot, guestCacheMiB, fresh, extra, savesStopped, packs, agent } = opts;
		const m = new Machine(opts, {
			module, codec, kernelId, abi, dir, bucket, data, mac, boot, guestCacheMiB, fresh, extra, savesStopped, packs, agent,
			image, layers, layerMs,
		});
		opts.onCreate?.(m);
		await m.#serial(() => m.#start());
		return m;
	}

	#make(file: string, name: string): Worker {
		const url = new URL(file, this.#opts.base ?? import.meta.url);
		return this.#opts.makeWorker?.(url, name) ?? new Worker(url, { type: "module", name });
	}

	/** Translated code that arrived. The guest uses it from now on, also in the next workers. */
	addPacks(packs: WebAssembly.Module[]): void {
		this.#cfg.packs = [...(this.#cfg.packs ?? []), ...packs];
		if (this.#worker) void this.ask("packs", packs).catch((e) => this.#emit("log", String(e)));
	}

	#set(s: State): void {
		if (this.state === s) return;
		this.state = s;
		this.#emit("state", s);
	}

	#emit(type: string, detail: unknown): void {
		this.dispatchEvent(new CustomEvent(type, { detail }));
	}

	#serial<T>(fn: () => Promise<T>): Promise<T> {
		// While the page ends, the guest stands still for its save, and no other order changes that.
		const p = this.#queue.then(() => this.#end?.over.promise).then(() => {
			if (this.#closed) throw new CodedError("state", "the machine is closed");
			return fn();
		});
		this.#queue = p.catch(() => {});
		return p;
	}

	async #start(): Promise<BootReport> {
		while (this.#end) await this.#end.over.promise;
		if (this.#closed) throw new CodedError("state", "the machine is closed");
		this.#asleep = this.#used = false;
		this.#set("starting");
		for (let tries = 1, damaged = 0; ;) {
			const w = this.#make(this.#opts.vmWorker ?? "vm-worker.js", "kernel");
			this.#worker = w;
			this.#seen = 0;
			let port: MessagePort | null = null;
			if (this.#net) {
				const c = new MessageChannel();
				this.#net.postMessage({ t: "guest", port: c.port1 }, [c.port1]);
				port = c.port2;
			}
			const booted = Promise.withResolvers<FromVm & { t: "boot" }>();
			const user = Promise.withResolvers<void>();
			user.promise.catch(() => {});
			w.onmessage = ({ data: m }: MessageEvent<FromVm>) => {
				if (m.t === "boot") booted.resolve(m);
				else if (m.t === "user") m.error ? user.reject(asError(m.error)) : user.resolve();
				else this.#onMessage(w, m);
			};
			this.#giveUp = (error) => {
				booted.resolve({ t: "boot", ok: false, resume: false, error });
				user.reject(asError(error));
			};
			w.onerror = (e) => {
				e.preventDefault();
				this.#ended(w, { code: "worker-failed", detail: e.message || "" });
			};
			w.postMessage({ t: "boot", protocol: PROTOCOL, cfg: this.#cfg, port, renews: this.#renews, closing: this.#closing } satisfies ToVm, port ? [port] : []);
			if (this.#used) w.postMessage({ t: "use" } satisfies ToVm);
			const b = await booted.promise;
			this.#cfg.fresh = false;
			if (this.#closed) throw new CodedError("state", "the machine is closed");
			if (b.ok) {
				this.#user = user.promise;
				this.report = b.report;
				this.#lastAt = Date.now();
				this.#set("running");
				this.#flushInput();
				return b.report;
			}
			w.terminate();
			this.#worker = null;
			this.#emit("log", `${b.error.code}: ${b.error.detail}`);
			// A damaged save is gone now, and the next worker takes the one before it: there are four places for a save. With
			// another fault it gets a second try. Then the machine boots without it, and the worker removes it only when that
			// boot has shown that it runs.
			const next = b.error.code === "snapshot-damaged" && damaged < 4;
			if (b.resume && (next || tries < 3)) {
				this.#cfg.noSource = true;
				if (next) damaged++;
				else this.#cfg.fresh = ++tries === 3;
				continue;
			}
			this.#set("off");
			throw asError(b.error);
		}
	}

	#onMessage(w: Worker, m: FromVm): void {
		switch (m.t) {
			case "out":
				this.#seen += m.data.length; return this.#emit("output", m.data);
			case "log": return this.#emit("log", m.msg);
			case "note": return this.#emit("note", m.note);
			case "reply": {
				const c = this.#calls.get(m.id); this.#calls.delete(m.id);
				if (m.error === undefined) c?.resolve(m.value as never);
				else c?.reject(asError(m.error));
				return;
			}
			case "woke":
				if (w !== this.#worker || this.state !== "parked") return;
				this.#lastAt = Date.now();
				this.#set("running");
				return this.#emit("wake", m.why);
			case "exit":
				if (m.saved) return;
				this.#emit("exit", m);
				this.#ended(w, { code: "guest-ended", detail: m.reason });
		}
	}

	#ended(w: Worker, why: Fault): void {
		if (w !== this.#worker) return;
		this.#drop(why);
		this.#set("off");
	}

	/** End the worker. This gives the guest's memory back to the system. Nobody waits for an answer of it any more. */
	#drop(why: Fault): void {
		this.#worker?.terminate();
		this.#worker = null;
		this.#giveUp?.(why);
		this.#giveUp = null;
		const calls = [...this.#calls.values()];
		this.#calls.clear();
		for (const c of calls) c.reject(asError(why));
	}

	#call<T>(op: (ToVm & { t: "call" })["op"], arg?: unknown, transfer: Transferable[] = []): Promise<T> {
		const w = this.#worker;
		if (!w) return Promise.reject(new CodedError("state", this.state));
		return new Promise<T>((resolve, reject) => {
			const id = ++this.#id;
			this.#calls.set(id, { resolve: resolve as (v: never) => void, reject });
			w.postMessage({ t: "call", id, op, arg } satisfies ToVm, transfer);
		});
	}

	#flushInput(): void {
		// A repeated close must see input that came after the first request.
		if (this.#end) return;
		for (const data of this.#input.splice(0)) this.#worker?.postMessage({ t: "write", data } satisfies ToVm);
	}

	/** Somebody uses this machine now (Vm.use). */
	use(): void {
		if (!this.#used) this.#worker?.postMessage({ t: "use" } satisfies ToVm);
		this.#used = true;
	}

	/** The worker of a machine that stands still is about to end. */
	#leaving = false;

	/** Type into the console. A frozen or suspended machine wakes up for it. */
	write(text: string | Uint8Array): void {
		if (this.state === "off") return;
		this.#input.push(typeof text === "string" ? new TextEncoder().encode(text) : text);
		// The worker wakes a parked guest for it, if it stays. Else the bytes wait here for the next worker.
		if (this.state === "running" || this.state === "parked" && !this.#leaving) return this.#flushInput();
		// It stays, if there is still time for that.
		if (this.#leaving) this.#worker?.postMessage({ t: "need" } satisfies ToVm);
		if (this.state !== "starting") void this.resume().catch((e) => this.#emit("log", String(e)));
	}

	resize(cols: number, rows: number): void {
		this.#worker?.postMessage({ t: "resize", cols, rows } satisfies ToVm);
	}

	/** Run a shell command as root, or a program. A compaction does not start while it runs. */
	exec(what: string | Program): Promise<{ stdout: string; stderr: string; exitCode: number | null; signal?: string | null }> {
		return this.#call("exec", what);
	}

	/** An operation of the worker's own hooks. `transfer`: objects that go to the worker, for example a MessagePort. */
	ask<T>(op: string, arg?: unknown, transfer?: Transferable[]): Promise<T> {
		// These change the state of the machine, and have methods of their own.
		if (["freeze", "thaw", "release"].includes(op)) return Promise.reject(new CodedError("protocol", `ask("${op}")`));
		return this.#call(op, arg, transfer);
	}

	/** Fetch the rest of the image while the guest is quiet, in this worker and in those after it. */
	async fetchRest(): Promise<void> {
		this.#cfg.rest = true;
		await this.#call("fetch-rest");
	}

	/** Write everything that the guest has to its disks. */
	sync(): Promise<boolean> {
		return this.#call("sync");
	}

	/** Save the machine and hold it: running -> frozen. If it rejects, the guest runs on. */
	freeze(o?: { keepCaches?: boolean }): Promise<FreezeReport> {
		return this.#serial(() => this.#freeze(o));
	}

	/**
	 * Save the machine and let it stand still until something needs it:
	 * running -> parked. While it is parked, nothing writes to its disks, so a
	 * tab that ends without a word comes back with all of it. It rejects with
	 * "save-cancelled" when something needs the guest during the save, and with
	 * "guest-works" when the user has a job, or when the guest cannot say that.
	 * `noJobs`: the caller knows that there is none.
	 */
	park(o: { noJobs?: boolean } = {}): Promise<FreezeReport> {
		return this.#serial(() => this.#freeze({ ...o, park: true }));
	}

	async #freeze(o?: { keepCaches?: boolean; park?: boolean; noJobs?: boolean }): Promise<FreezeReport> {
		if (this.state !== "running") throw new CodedError("state", this.state);
		this.#set("freezing");
		try {
			const r = await this.#call<FreezeReport>("freeze", { ...o, page: this.#page() });
			this.#set(o?.park ? "parked" : "frozen");
			return r;
		} catch (e) {
			this.#lastAt = Date.now();
			if (this.#worker) this.#set("running");
			this.#flushInput();
			throw e;
		}
	}

	#page(): PageNote {
		return { text: this.#opts.pageState?.() ?? "", seen: this.#seen };
	}

	/** The save at the end of the page: the worker that makes it, and its answer. `over`: the page did not end. */
	#end: { worker: Worker | null; done: Int32Array; over: PromiseWithResolvers<void>; timer: ReturnType<typeof setTimeout> } | null = null;

	/**
	 * The page ends: save the machine before this returns. It holds the thread for `ms` at most, because a page that ends can wait in no
	 * other way. A second call waits longer for the same save, or tries again if that one did not work. False: it is not proven.
	 * After it the guest stands still and no other order changes that, until goOn(), or until the page has shown that it goes on. Between
	 * two workers the save of the last one is the newest state, and the next one waits.
	 */
	saveNow(ms: number): boolean {
		// The worker cannot save input that still waits on the page. All else is saved, but the answer is no.
		const all = !this.#input.length;
		if (!this.#end || this.#end.worker !== this.#worker || [FAILED, OLDER].includes(Atomics.load(this.#end.done, 0))) {
			const between = !this.#worker && this.state === "suspended";
			if (!between && !this.#worker || !["starting", "running", "freezing", "frozen", "parked", "suspended"].includes(this.state) || !globalThis.crossOriginIsolated) return false;
			clearTimeout(this.#end?.timer); Atomics.store(this.#closing!, 0, 1);
			this.#end = {
				worker: this.#worker, done: new Int32Array(new SharedArrayBuffer(4)), over: this.#end?.over ?? Promise.withResolvers<void>(),
				timer: setTimeout(() => this.goOn(), STILL_HERE),
			};
			if (between) Atomics.store(this.#end.done, 0, SAVED);
			this.#worker?.postMessage({ t: "save-now", done: this.#end.done, page: this.#page(), asks: navigator.userActivation?.hasBeenActive } satisfies ToVm);
		}
		const { done } = this.#end;
		for (const end = performance.now() + ms; [0, WRITTEN].includes(Atomics.load(done, 0)) && performance.now() < end;);
		return all && Atomics.load(done, 0) === SAVED;
	}

	/** The save of saveNow() is in its file with all input, but perhaps not proven yet: if the page ends now, the next visit checks it and goes on from it. OLDER is another save, and what programs did since then is not in it. */
	get written(): boolean {
		return !!this.#end && !this.#input.length && [SAVED, WRITTEN].includes(Atomics.load(this.#end.done, 0));
	}

	/** The page ends now: saveNow() was called, and goOn() was not. */
	get ending(): boolean {
		return this.#end !== null;
	}

	/** The page did not end after all. */
	goOn(): void {
		const end = this.#end;
		if (!end) return;
		this.#end = null; Atomics.store(this.#closing!, 0, 0);
		clearTimeout(end.timer);
		if (end.worker === this.#worker) end.worker?.postMessage({ t: "go-on" } satisfies ToVm);
		end.over.resolve();
		if (this.state === "running" || this.state === "parked" && !this.#leaving) this.#flushInput();
	}

	/** Give the RAM of a frozen or parked machine back: -> suspended. */
	release(): Promise<void> {
		return this.#serial(() => this.#release());
	}

	async #release(): Promise<void> {
		if (this.state !== "frozen" && this.state !== "parked") throw new CodedError("state", this.state);
		this.#leaving = true;
		try {
			await this.#call("release");
		} catch (e) {
			// The file is damaged, or something needs the guest, and it is still here. It goes on, but not while the page ends.
			await this.#end?.over.promise;
			// Refused: it goes on already.
			if (this.#worker) await this.#call("thaw").catch(() => {});
			if (this.#worker) {
				this.#set("running");
				this.#flushInput();
			}
			throw e;
		} finally {
			this.#leaving = false;
		}
		this.#drop({ code: "state", detail: "the machine is suspended" });
		this.#set("suspended");
	}

	/** Let the guest run again: from RAM if it is frozen, from the file if it is suspended. */
	resume(): Promise<void> {
		if (this.state === "freezing") this.#worker?.postMessage({ t: "cancel" } satisfies ToVm);
		return this.#serial(async () => {
			if (this.state === "frozen" || this.state === "parked") {
				// A parked one can wake by itself at this moment.
				await this.#call("thaw").catch((e) => { if ((this.state as State) !== "running") throw e; });
				this.#asleep = false;
				this.#set("running");
				this.#flushInput();
			} else if (this.state === "suspended") await this.#start();
		});
	}

	/** Save the machine and give all its RAM back. A parked machine is saved already: the result is then null. */
	suspend(): Promise<FreezeReport | null> {
		return this.#serial(async () => {
			const r = this.state === "parked" ? null : await this.#freeze();
			await this.#release();
			return r;
		});
	}

	/** Give back the memory that the guest does not use. */
	compact(): Promise<Compaction> {
		return this.#serial(async () => {
			const s = await this.#call<VmStats>("stats"), t0 = performance.now();
			const freeze = await this.#freeze();
			await this.#release();
			const boot = await (this.#renews = true, this.#start()).finally(() => (this.#renews = false));
			// The file was read back before the release, so this is a fault of the disk or of the kernel.
			if (boot.how !== "resumed") throw new CodedError("snapshot-damaged", "the machine did not resume and was booted again");
			// Without its program the guest runs too, and it can be saved again.
			await this.#user.catch((e) => this.#emit("log", `the program of the guest: ${(e as Error).message}`));
			const c: Compaction = { at: Date.now(), ms: performance.now() - t0, freeze, boot, before: s.peakUsed, after: freeze.live * 4096 };
			this.lastCompaction = c;
			this.compactions++;
			this.#emit("compaction", c);
			return c;
		});
	}

	/** Resolves when the guest's user space answers, and rejects if it does not. */
	get ready(): Promise<void> {
		return this.#user;
	}

	async refresh(): Promise<MachineStats> {
		const s = await this.#call<VmStats>("stats");
		this.stats = { ...s, offline: s.offline && !this.#opts.partial, state: this.state, hostCacheBytes: s.image?.ramBytes ?? 0, lastCompaction: this.lastCompaction, compactions: this.compactions };
		this.#emit("stats", this.stats);
		return this.stats;
	}

	async #policyTick(): Promise<void> {
		if (this.state !== "running") return;
		const s = await this.refresh().catch(() => null);
		if (!s || !this.policy || this.state !== "running") return;
		const action = decide({
			now: Date.now(), hidden: this.#view.hidden, hiddenSince: this.#hiddenSince, quietSince: s.quietSince ?? Infinity,
			lastAt: this.#lastAt, held: s.peakUsed, needed: s.needed, sessions: s.sessions + (s.jobs?.length ?? 0),
		}, this.policy);
		if (action === "none") return;
		try {
			if (action === "compact") return void await this.compact();
			this.#asleep = true;
			await this.suspend();
			// The page came back during the save.
			if (!this.#view.hidden) await this.resume();
		} catch (e) {
			this.#emit("log", `${action}: ${(e as Error).message}`);
		}
	}

	/** End the machine without a word to the guest, as if its power went off. */
	close(): void {
		this.#closed = true;
		clearInterval(this.#timer); clearTimeout(this.#end?.timer);
		this.#unwatch();
		this.#end?.over.resolve(); this.#end = null;
		this.#drop({ code: "state", detail: "the machine is closed" });
		if (typeof this.#opts.netWorker !== "object") this.#net?.terminate();
		this.#set("off");
	}
}
