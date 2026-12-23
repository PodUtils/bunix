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
import { PROTOCOL } from "./protocol.ts";
import type { FromVm, PageNote, Program, ToVm } from "./serve-vm.ts";
import type { BootReport, FreezeReport, VmConfig, VmStats } from "./vm.ts";

export type State = "off" | "starting" | "running" | "freezing" | "frozen" | "parked" | "suspended";

export interface MachineOptions extends Omit<VmConfig, "module" | "codec"> {
	/** The compiled kernel and the bytes of codec.wasm, if the page has them already. */
	module?: WebAssembly.Module;
	codec?: ArrayBuffer;
	/** URLs of the kernel and of the workers' directory. Default: next to this script. */
	kernelUrl?: string;
	base?: string;
	/** A Wisp server for the guest's network. Without it the guest has no network card. */
	wisp?: string;
	/**
	 * Another network worker than net-worker.js. It must take the messages
	 * ToNet (net-worker.ts). A worker that is given as an object belongs to
	 * the caller, and close() does not end it.
	 */
	netWorker?: string | Worker;
	/** Another entry of the kernel's worker than vm-worker.js (serve-vm.ts). */
	vmWorker?: string;
	/** Called with the machine before it starts, to listen to its first events. */
	onCreate?: (m: Machine) => void;
	/** A text of the page that each save keeps, for example what is on its terminal. BootReport.page has it after a resume. */
	pageState?: () => string;
	/** Whether the user sees the machine. Default: the document, or always where there is none. */
	view?: View;
	/** Makes the workers. Default: new Worker(). */
	makeWorker?: (url: URL, name: string) => Worker;
	/** When to compact without being asked; false: never. */
	policy?: Partial<PolicyOptions> | false;
	/** How often stats() is refreshed and the policy runs. Default 2 s. */
	everyMs?: number;
}

/** The eyes of the user on the machine. A page, a native window and a test each have their own. */
export interface View {
	readonly hidden: boolean;
	/** Call `fn` after each change. The result ends that. */
	onChange(fn: () => void): () => void;
}

export function documentView(): View {
	if (typeof document === "undefined") return { hidden: false, onChange: () => () => {} };
	return {
		get hidden() { return document.visibilityState === "hidden"; },
		onChange(fn) {
			document.addEventListener("visibilitychange", fn);
			return () => document.removeEventListener("visibilitychange", fn);
		},
	};
}

export interface Compaction {
	at: number;
	/** The guest's pause, from the freeze to the resumed guest's first answer. */
	ms: number;
	freeze: FreezeReport;
	boot: BootReport;
	/** Estimated bytes of guest memory that the renderer held before, and holds now. */
	before: number;
	after: number;
}

export interface MachineStats extends VmStats {
	state: State;
	/** Bytes of RAM that the image cache of the host holds. */
	hostCacheBytes: number;
	lastCompaction: Compaction | null;
	compactions: number;
}

/** Events: state (State), output (Uint8Array), stats (MachineStats), compaction (Compaction), log (string), note (from a hook of the worker), exit. */
export class Machine extends EventTarget {
	state: State = "off";
	/** The last boot or resume. */
	report: BootReport | null = null;
	stats: MachineStats | null = null;
	lastCompaction: Compaction | null = null;
	compactions = 0;
	policy: PolicyOptions | null;
	#cfg: VmConfig;
	#opts: MachineOptions;
	#worker: Worker | null = null;
	/** Bytes of the console that came from this worker. */
	#seen = 0;
	#net: Worker | null = null;
	#calls = new Map<number, { resolve: (v: never) => void; reject: (e: Error) => void }>();
	#id = 0;
	#timer: ReturnType<typeof setInterval>;
	/** The time of the last boot, resume or failed freeze. */
	#lastAt = 0;
	/** Input that came while no guest could take it. */
	#input: Uint8Array[] = [];
	/** One change of state at a time. */
	#queue: Promise<unknown> = Promise.resolve();
	#user: Promise<void> = Promise.resolve();
	#hiddenSince = Date.now();
	/** The policy suspended the machine, so it wakes up when the page is visible again. */
	#asleep = false;
	readonly #view: View;
	#unwatch: () => void;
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
		const { kernelId, abi, dir, bucket, image, data, mac, boot, guestCacheMiB, fresh, extra, savesStopped, packs, agent } = opts;
		const m = new Machine(opts, {
			module, codec, kernelId, abi, dir, bucket, data, mac, boot, guestCacheMiB, fresh, extra, savesStopped, packs, agent,
			image,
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
		const p = this.#queue.then(fn);
		this.#queue = p.catch(() => {});
		return p;
	}

	async #start(): Promise<BootReport> {
		this.#asleep = false;
		this.#set("starting");
		for (let tries = 1; ; tries++) {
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
			w.onerror = (e) => {
				e.preventDefault();
				const error: Fault = { code: "worker-failed", detail: e.message || "" };
				booted.resolve({ t: "boot", ok: false, resume: false, error });
				this.#ended(w, error);
			};
			w.postMessage({ t: "boot", protocol: PROTOCOL, cfg: this.#cfg, port } satisfies ToVm, port ? [port] : []);
			const b = await booted.promise;
			this.#cfg.fresh = false;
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
			// A damaged snapshot is gone now, and any other one gets a second try. Then the machine boots without it, and the
			// worker removes it only when that boot has shown that it runs.
			if (b.resume && tries < 3) {
				this.#cfg.noSource = true;
				this.#cfg.fresh = tries === 2;
				continue;
			}
			this.#set("off");
			throw asError(b.error);
		}
	}

	#onMessage(w: Worker, m: FromVm): void {
		switch (m.t) {
			case "out":
				this.#seen += m.data.length;
				return this.#emit("output", m.data);
			case "log": return this.#emit("log", m.msg);
			case "note": return this.#emit("note", m.note);
			case "reply": {
				const c = this.#calls.get(m.id);
				this.#calls.delete(m.id);
				if (m.error === undefined) c?.resolve(m.value as never);
				else c?.reject(asError(m.error));
				return;
			}
			case "woke":
				if (w !== this.#worker || this.state !== "parked") return;
				this.#lastAt = Date.now();
				this.#emit("log", `the machine goes on: ${m.why}`);
				return this.#set("running");
			case "exit":
				if (m.saved) return;
				this.#emit("exit", m);
				this.#ended(w, { code: "guest-ended", detail: m.reason });
		}
	}

	#ended(w: Worker, why: Fault): void {
		if (w !== this.#worker) return;
		this.#drop();
		for (const c of this.#calls.values()) c.reject(asError(why));
		this.#calls.clear();
		this.#set("off");
	}

	/** End the worker. This gives the guest's memory back to the system. */
	#drop(): void {
		this.#worker?.terminate();
		this.#worker = null;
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
		for (const data of this.#input.splice(0)) this.#worker?.postMessage({ t: "write", data } satisfies ToVm);
	}

	/** Type into the console. A frozen or suspended machine wakes up for it. */
	write(text: string | Uint8Array): void {
		if (this.state === "off") return;
		this.#input.push(typeof text === "string" ? new TextEncoder().encode(text) : text);
		// The worker wakes a parked guest for it.
		if (this.state === "running" || this.state === "parked") this.#flushInput();
		else if (this.state !== "starting") void this.resume().catch((e) => this.#emit("log", String(e)));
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
	 * "save-cancelled" when something needs the guest during the save.
	 */
	park(): Promise<FreezeReport> {
		return this.#serial(() => this.#freeze({ park: true }));
	}

	async #freeze(o?: { keepCaches?: boolean; park?: boolean }): Promise<FreezeReport> {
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

	/** The answer to the save at the end of the page. */
	#last: Int32Array | null = null;

	/**
	 * The page ends: save the machine before this returns. It holds the thread
	 * for `ms` at most, because a page that ends can wait in no other way. A
	 * second call waits longer for the same save, or tries again if that one
	 * did not work. False: it is not complete.
	 * After it the guest stands still, until goOn().
	 */
	saveNow(ms: number): boolean {
		if (!this.#last || Atomics.load(this.#last, 0) === 2) {
			if (!this.#worker || !["running", "freezing", "frozen", "parked"].includes(this.state) || !globalThis.crossOriginIsolated) return false;
			this.#last = new Int32Array(new SharedArrayBuffer(4));
			this.#worker.postMessage({ t: "save-now", done: this.#last, page: this.#page() } satisfies ToVm);
		}
		const done = this.#last;
		for (const end = performance.now() + ms; !Atomics.load(done, 0) && performance.now() < end;);
		return Atomics.load(done, 0) === 1;
	}

	/** The page did not end after all. */
	goOn(): void {
		if (!this.#last) return;
		this.#last = null;
		this.#worker?.postMessage({ t: "go-on" } satisfies ToVm);
	}

	/** Give the RAM of a frozen or parked machine back: -> suspended. */
	release(): Promise<void> {
		return this.#serial(() => this.#release());
	}

	async #release(): Promise<void> {
		if (this.state !== "frozen" && this.state !== "parked") throw new CodedError("state", this.state);
		try {
			await this.#call("release");
		} catch (e) {
			// The file is damaged, and the guest is still here. It goes on, and the next save has all pages.
			if (this.#worker) {
				await this.#call("thaw").catch(() => {});
				this.#set("running");
				this.#flushInput();
			}
			throw e;
		}
		this.#drop();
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
			const boot = await this.#start();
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
		this.stats = { ...s, state: this.state, hostCacheBytes: s.image?.ramBytes ?? 0, lastCompaction: this.lastCompaction, compactions: this.compactions };
		this.#emit("stats", this.stats);
		return this.stats;
	}

	async #policyTick(): Promise<void> {
		if (this.state !== "running") return;
		const s = await this.refresh().catch(() => null);
		if (!s || !this.policy || this.state !== "running") return;
		const action = decide({
			now: Date.now(), hidden: this.#view.hidden, hiddenSince: this.#hiddenSince, quietSince: s.quietSince ?? Infinity,
			lastAt: this.#lastAt, held: s.peakUsed, needed: s.needed, sessions: s.sessions,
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
		clearInterval(this.#timer);
		this.#unwatch();
		this.#drop();
		if (typeof this.#opts.netWorker !== "object") this.#net?.terminate();
		this.#set("off");
	}
}
