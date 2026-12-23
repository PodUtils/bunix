// SPDX-License-Identifier: 0BSD
// Tabs on one storage for sessions.ts, and what must be true for the work of
// the user at each step.

import { createHash } from "node:crypto";
import { setImmediate as nextTurn } from "node:timers/promises";
import { parentPort } from "node:worker_threads";
import { CodedError } from "../../mem/src/codes.ts";
import type { Machine, MachineOptions } from "../../mem/src/machine.ts";
import { Claim, KeptError } from "../src/claim.ts";
import type { Content } from "../src/content.ts";
import { lockName, type MachineRecord, Machines } from "../src/machines.ts";
import type { Release } from "../src/release.ts";
import { Session } from "../src/session.ts";
import { type Book, Clock, type Data, type Difference, Host, interrupted, Locks, type Media, missing, owner, primary, type Tab } from "./sessions-browser.ts";
import { Guest } from "./sessions-guest.ts";
import { MemDir, release, wasm } from "./unit/fakes.ts";

export class World {
	seed: number;
	randomState: number;
	clock = new Clock();
	locks = new Locks();
	root = new MemDir();
	tabs: Tab[] = [];
	media = new Map<string, Media>();
	books = new Map<string, Book>();
	trace: string[] = [];
	first?: Difference;
	serial = 1;
	work = 0;
	tabNumber = 0;
	copyNumber = 2;
	chaos = false;
	failPark = false;
	failTrial = false;
	newest: Release | null = null;
	one!: Data;
	two!: Data;
	module = new WebAssembly.Module(wasm("swarm"));
	corruptSnapshot = false;
	dropRecord = false;

	constructor(seed: number) { this.seed = seed; this.randomState = seed >>> 0; }
	pick(n: number) {
		let a = this.randomState = (this.randomState + 0x6d2b79f5) >>> 0;
		a = Math.imul(a ^ a >>> 15, a | 1);
		a ^= a + Math.imul(a ^ a >>> 7, a | 61);
		return ((a ^ a >>> 14) >>> 0) % n;
	}
	diff(where: string, expected: unknown, actual: unknown) {
		this.first ??= { where, expected, actual };
	}
	eq(where: string, actual: unknown, expected: unknown) {
		if (actual !== expected) this.diff(where, expected, actual);
	}
	book(id: string) {
		if (!this.books.has(id)) this.books.set(id, {
			exists: false, erased: false, disk: 0, committed: null, reported: null,
		});
		return this.books.get(id)!;
	}
	drive(id: string) {
		if (!this.media.has(id)) this.media.set(id, { disk: 0, snap: null });
		return this.media.get(id)!;
	}
	async lag() { await this.clock.delay(1 + this.pick(9)); }
	fails(n: number) { return this.chaos && this.pick(n) === 0; }
	writer(t: Tab, id: string, action: string, admin = false) {
		if (t.cut) throw interrupted();
		if (t.ended && !admin) this.diff(action, "live session", `ended tab ${t.n}`);
		this.eq(`${action} owner of ${id}`, this.locks.held.get(lockName(id))?.tab?.n ?? null, t.n);
	}
	// Each lookup returns a new capability. A handle to a removed directory
	// still points at that object. It cannot write into a replacement directory.
	directory(node: MemDir, path: string[], t?: Tab, admin = false): FileSystemDirectoryHandle {
		const w = this;
		const valid = () => { if (t?.cut) throw interrupted(); };
		const change = (parts: string[], op: string) => {
			valid();
			if (t && parts[0] === "machines-2" && parts[1]) w.writer(t, parts[1], op, admin);
		};
		return {
			async getDirectoryHandle(name: string, o: { create?: boolean } = {}) {
				await w.lag(); valid();
				const p = [...path, name];
				if (o.create && !node.dirs.has(name)) change(p, "mkdir");
				const child = await node.getDirectoryHandle(name, o);
				return w.directory(child, p, t, admin);
			},
			async getFileHandle(name: string, o: { create?: boolean } = {}) {
				await w.lag(); valid();
				const p = [...path, name];
				if (!node.files.has(name)) {
					if (!o.create) throw missing(name);
					change(p, "create file");
					node.files.set(name, new Uint8Array());
				}
				return {
					async getFile() {
						await w.lag(); valid();
						if (!node.files.has(name)) throw missing(name);
						return new Blob([node.files.get(name)!]);
					},
					async createWritable() {
						valid();
						let data = "";
						return {
							async write(text: string) { await w.lag(); valid(); data += text; },
							async close() {
								await w.lag();
								change(p, `commit ${name}`);
								if (w.fails(55)) throw new CodedError("disk-full", name);
								const record: MachineRecord | null = name === "machine.json" ? JSON.parse(data) : null;
								const b = w.book(p[1]!);
								if (record?.state === "gone") {
									b.erased ||= b.exists;
									b.exists = false;
								}
								if (record?.state === "ready") {
									if (b.erased) w.diff("record committed after erase", "gone", record.id);
									b.exists = true;
								}
								node.files.set(name, new TextEncoder().encode(data));
								if (w.dropRecord && record?.state === "ready") node.files.delete(name);
							},
						};
					},
				};
			},
			async removeEntry(name: string, o: { recursive?: boolean } = {}) {
				await w.lag(); change([...path, name], "unlink");
				await node.removeEntry(name, o);
				if (path.length === 1 && path[0] === "machines-2") w.media.delete(name);
			},
			async *keys() { valid(); yield* node.keys(); },
		} as unknown as FileSystemDirectoryHandle;
	}
	machines(t?: Tab, admin = false) {
		return new Machines(async () => this.directory(this.root, [], t, admin), () => t?.host.now() ?? this.clock.now,
			async (id) => !t || admin || this.locks.held.get(lockName(id))?.tab === t);
	}
	install() {
		const w = this;
		// Keep digest completion in the same deterministic microtask schedule.
		Object.defineProperty(crypto.subtle, "digest", { configurable: true,
			value: async (algorithm: string | { name: string }, input: ArrayBuffer | ArrayBufferView) => {
				const name = typeof algorithm === "string" ? algorithm : algorithm.name;
				const bytes = ArrayBuffer.isView(input)
					? new Uint8Array(input.buffer, input.byteOffset, input.byteLength) : new Uint8Array(input);
				return Uint8Array.from(createHash(name.replace("-", "").toLowerCase()).update(bytes).digest()).buffer;
			},
		});
		Object.defineProperty(crypto, "getRandomValues", { configurable: true,
			value: (a: Uint8Array) => { for (let i = 0; i < a.length; i++) a[i] = w.pick(256); return a; },
		});
		Object.defineProperty(navigator, "locks", { configurable: true, value: this.locks });
		Object.assign(globalThis, {
			setTimeout: (fn: () => void, ms = 0) => w.clock.later(ms, fn),
			clearTimeout: (id: number) => w.clock.cancel(id),
		});
		AbortSignal.timeout = (ms: number) => {
			const c = new AbortController();
			w.clock.later(ms, () => c.abort(new DOMException("too late", "TimeoutError")));
			return c.signal;
		};
		const channels = new Set<Channel>();
		class Channel {
			name: string;
			tab = owner.getStore();
			onmessage?: (e: { data: unknown }) => unknown;
			constructor(name: string) { this.name = name; channels.add(this); }
			postMessage(data: unknown) {
				for (const c of channels) if (c !== this && c.name === this.name) {
					w.clock.later(1, () => {
						if (channels.has(c) && !c.tab?.cut) c.onmessage?.({ data: structuredClone(data) });
					}, c.tab);
				}
			}
			close() { channels.delete(this); }
		}
		Object.defineProperty(globalThis, "BroadcastChannel", { configurable: true, value: Channel });
	}
	async step(name: string, action: () => unknown) {
		this.trace.push(name);
		parentPort!.postMessage({ step: name });
		let done = false, problem: unknown;
		Promise.resolve().then(action).catch(e => { problem = e; }).finally(() => { done = true; });
		// One turn drains the entire native promise queue, including fire-and-forget
		// continuations from Session. Only then select the next virtual task.
		for (;;) {
			await nextTurn();
			if (this.first) throw Error(this.first.where);
			if (!this.clock.one()) break;
		}
		if (!done) this.diff(name, "settled promise", "pending with no runnable task");
		if (problem) throw problem;
		if (this.first as Difference | undefined) throw Error(this.first!.where);
	}
	tab(id = primary) {
		const t: Tab = {
			n: ++this.tabNumber, id, cut: false, ended: false, frozen: false, mail: [],
			host: new Host(), warnings: 0, leaving: false, files: undefined!,
		};
		t.files = this.machines(t);
		this.tabs.push(t);
		return t;
	}
	/** The page waits for end(): the last change of the record can still run. Then nothing may come from this tab. */
	end(t: Tab): Promise<void> {
		return t.ending ??= owner.run(t, async () => { await t.session?.end(); }).catch(() => {}).then(() => { t.ended = true; });
	}
	close(t: Tab, unload = false) {
		if (unload) this.lastSave(t);
		const { claim } = t;
		t.claim = undefined;
		if (t.cut) t.ended = true;
		return this.end(t).then(() => claim?.release());
	}
	lastSave(t: Tab) {
		const v = t.vm;
		if (t.session?.saveNow(40) && v) this.report(v, "beforeunload");
	}
	thaw(t: Tab) {
		t.frozen = false;
		for (const fn of t.mail.splice(0)) fn();
	}
	cut() {
		for (const t of this.tabs) {
			t.cut = true;
			this.close(t);
			this.thaw(t);
		}
	}
	report(v: Guest, what: string) {
		const b = this.book(v.t.id);
		const intended = v.lastImage;
		if (!intended) return this.diff(what, "completed snapshot", null);
		b.reported = { ...intended };
		const image = this.drive(v.t.id).snap;
		this.eq(`${what} saved counter`, image?.mem ?? null, intended.mem);
		this.eq(`${what} saved disk`, image?.disk ?? null, intended.disk);
	}
	async open(t: Tab, takeover = false, create = false, parent?: MachineRecord["parent"]) {
		return owner.run(t, async () => {
			const ask = async (lose: boolean) => {
				t.leaving = true;
				const before = t.vm?.expected, warnings = t.warnings;
				await t.session?.leave(lose);
				t.ended = true;
				const d = this.drive(t.id);
				if (!lose && !t.cut && before !== undefined && before !== d.disk &&
					!(d.snap?.disk === d.disk && d.snap.mem === before) && t.warnings === warnings) {
					this.diff("voluntary hand-over lost work silently", before, { disk: d.disk, snapshot: d.snap });
				}
			};
			const lost = () => {
				// The kernel independently hears the forced takeover. Page callbacks
				// in a frozen tab can run only after the browser lets it continue.
				t.vm?.close();
				if (t.frozen) t.mail.push(() => this.end(t));
				else this.end(t);
			};
			const name = lockName(t.id);
			const c = takeover ? await Claim.takeOver(name, ask, lost).catch((e) => {
				// The user takes it from a tab that does not answer.
				if (e instanceof KeptError && e.code === null) return Claim.takeOver(name, ask, lost, true);
				throw e;
			}) : await Claim.take(name, ask, lost);
			if (!c) return false;
			t.claim = c;
			if (t.cut || t.ended) { c.release(); return false; }
			const r = create
				? await t.files.create({ id: t.id, system: "test", release: this.one.release, parent })
				: await t.files.get(t.id);
			if (!r || (!create && r.state !== "ready")) { await this.close(t); return false; }
			const release = await t.files.release(t.id);
			if (!release) throw Error(`missing named release for ${t.id}`);
			if (t.cut || t.ended) return false;
			const content = {
				places: [], keep: async () => this.lag(),
				wasm: async () => { await this.lag(); return this.module; },
				bytes: async () => { await this.lag(); return new ArrayBuffer(8); },
				hold: async (fn: () => Promise<unknown>) => fn(),
			} as unknown as Content;
			const s = t.session = new Session({
				host: t.host, machines: t.files, record: r, release, newest: this.newest,
				content, fresh: create, background: false, config: {}, page: new URL("http://site/"),
				base: "http://site/p/", relay: [], times: { sleepAfter: 5000, quietVisible: 1000 },
				open: async (opts: MachineOptions) => {
					this.writer(t, t.id, "start worker");
					for (const other of this.tabs) if (other.id === t.id && other.vm && !other.vm.closed) {
						this.diff("simultaneous machine handles", t.n, [other.n, t.n]);
					}
					const v = t.vm = new Guest(this, t, String(opts.kernelId));
					opts.onCreate?.(v as unknown as Machine);
					await v.call("open");
					if (this.failTrial && s.record.previous) {
						this.failTrial = false;
						throw new CodedError("guest-fault", "trial kernel");
					}
					v.boot();
					return v as unknown as Machine;
				},
			});
			for (const event of ["state", "step", "progress", "output", "stats", "net", "log", "proven",
				"off", "went-back", "saving", "compaction", "fail"]) {
				s.addEventListener(event, e => {
					if (t.cut) return;
					const d = (e as CustomEvent).detail;
					if (t.gone) this.diff("publication after end", "no event", { tab: t.n, event, detail: d });
					if (event === "fail" || (event === "log" && /leave:|failed|refused|did not|disk-full/i.test(String(d)))) t.warnings++;
					if (event === "state" && d === "gone") t.gone = true;
					if (t.vm && ((event === "state" && d === "asleep") || (event === "log" && /^kept\b/.test(d)))) {
						this.report(t.vm, String(d));
					}
				});
			}
			await s.start();
			return true;
		});
	}
	async catalogue() {
		const fs = this.machines();
		const rows = await fs.list();
		const ids = new Set(rows.map(r => r.id));
		for (const [id, b] of this.books) {
			this.eq(`catalogue ${id}`, ids.has(id), b.exists && !b.erased);
			if (b.erased) this.eq(`erased medium ${id}`, this.media.has(id), false);
		}
		for (const r of rows) {
			if (!await fs.release(r.id)) this.diff("named release", r.release, null);
			if (r.previous && !await fs.release(r.id, "previous")) this.diff("rollback release", r.previous, null);
		}
	}
	async sweep() {
		const t = this.tab();
		const admin = this.machines(t, true);
		await owner.run(t, () => admin.sweep(async (id, fn) => {
			const c = await Claim.take(lockName(id), async () => {}, () => {});
			if (c) try { await fn(); } finally { c.release(); }
		}));
		t.ended = true;
	}
	async erase(t: Tab) {
		if (!t.claim || t.ended) return;
		await this.end(t);
		try {
			await this.machines(t, true).remove(t.id);
			this.book(t.id).erased = true;
			this.book(t.id).exists = false;
		} finally { this.close(t); }
	}
}
