// SPDX-License-Identifier: 0BSD
// A session with stand-ins for the host, the storage and the machine.

import { CodedError, type Code } from "../../../mem/src/codes.ts";
import type { Machine, MachineOptions } from "../../../mem/src/machine.ts";
import { Content } from "../../src/content.ts";
import { Machines, type MachineRecord } from "../../src/machines.ts";
import { digestOf, onImage, type Release } from "../../src/release.ts";
import { Session, type SessionOptions } from "../../src/session.ts";
import { asRoot, FakeHost, MemCaches, MemDir, release, settle, site, wasm } from "./fakes.ts";

export type How = "resumed" | "booted" | "source";

/** A machine that does what the test says. */
export class FakeMachine extends EventTarget {
	readonly o: MachineOptions;
	report: { how: How } | null = null;
	state = "running";
	stats = { peakUsed: 100e6, needed: 100e6, sessions: 0, fresh: false, quietSince: 0, jobs: [] as string[] | null };
	ready: Promise<void> = Promise.resolve();
	readonly ran: string[] = [];
	readonly did: string[] = [];
	packs: unknown[] = [];
	/** Operations of the guest that report a fault, or no answer. */
	bad: Record<string, "fault" | "silent" | "never"> = {};
	fail: Record<string, Code> = {};
	constructor(o: MachineOptions) {
		super();
		this.o = o;
	}
	async exec(p: { args?: string[] }) {
		const op = p.args!.at(-1)!, bad = this.bad[op];
		this.wake("event");
		this.ran.push(p.args!.slice(2).join(" "));
		if (bad === "never") await new Promise(() => {});
		return { stdout: bad === "silent" ? "" : JSON.stringify({ op, ok: !bad, ms: 1, faults: bad ? [{ step: "x", code: "exit", exit: 1 }] : [], ...(op === "ready" ? { cpus: 1, kernel: "7.3" } : {}) }), stderr: "", exitCode: 0 };
	}
	slow: Promise<void> = Promise.resolve();
	async #do(what: string, state?: string) {
		await this.slow;
		this.did.push(what);
		if (this.fail[what]) throw new CodedError(this.fail[what], what);
		if (state) this.state = state;
		return { bytes: 1, freeze: { bytes: 1 } };
	}
	/** How often it heard that somebody uses it. */
	used = 0;
	use() {
		this.used++;
	}
	/** A parked guest goes on. */
	wake(why: string) {
		if (this.state !== "parked") return;
		this.state = "running";
		this.stats.fresh = false;
		this.dispatchEvent(new CustomEvent("wake", { detail: why }));
	}
	park = async () => {
		const r = await this.#do("park", "parked");
		this.stats.fresh = true;
		return r;
	};
	compact = () => this.#do("compact");
	freeze = () => this.#do("freeze", "frozen");
	resume = () => this.#do("resume", "running");
	suspend = () => this.#do("suspend", "suspended");
	refresh = async () => this.stats;
	sync = async () => true;
	ask = async (op: string) => {
		this.did.push(op);
		if (this.fail[op]) throw new CodedError(this.fail[op]!, op);
	};
	fetchRest = () => this.ask("fetch-rest");
	addPacks = (m: unknown[]) => void this.packs.push(...m);
	resize() {}
	write = (d: string) => {
		this.wake("event");
		this.did.push(`write ${d}`);
	};
	close = () => void this.did.push("close");
	end(kind: string, code: number) {
		this.dispatchEvent(new CustomEvent("exit", { detail: { kind, code, reason: "test" } }));
	}
}

export interface World {
	root: MemDir;
	host: FakeHost;
	machines: Machines;
	made: FakeMachine[];
	events: string[];
	s: Session;
	one: Awaited<ReturnType<typeof release>>;
	record(): Promise<MachineRecord>;
	/** Wait until machine number `n` runs, or the session has this state. */
	at(n: number, state?: string): Promise<void>;
}

export async function world(o: { how?: How[]; newest?: Release; setup?: (m: FakeMachine, n: number) => void; words?: Parameters<typeof release>[0]; fetch?: (f: typeof fetch) => typeof fetch; fresh?: boolean; session?: Partial<SessionOptions> } = {}): Promise<World> {
	const one = await release(o.words), files = new Map(one.files);
	if (o.newest) for (const [d, p] of Object.entries(o.newest.parts)) if (p.role === "kernel") files.set(`c/${d}/${p.files[0]}`, wasm(o.newest.title));
	const host = new FakeHost(), root = new MemDir(), machines = new Machines(asRoot(root), () => host.now()), get = site(files);
	const content = new Content({ page: new URL("http://site/"), fetch: o.fetch?.(get) ?? get, caches: new MemCaches(), root: asRoot(root) });
	let record = await machines.create({ release: one.release, system: "test" });
	if (!o.fresh) record = await machines.proven(record, false, null);
	const made: FakeMachine[] = [], events: string[] = [];
	const s = new Session({
		host, machines, content, record, release: one.release, newest: o.newest ?? null, fresh: !!o.fresh, config: {}, page: new URL("http://site/"), base: "http://site/p/", relay: [],
		open: async (x) => {
			const m = new FakeMachine(x);
			made.push(m);
			o.setup?.(m, made.length);
			x.onCreate?.(m as unknown as Machine);
			await new Promise((r) => setTimeout(r, 1));
			if (m.fail.open) throw new CodedError(m.fail.open, "open");
			m.report = { how: o.how?.[made.length - 1] ?? "booted" };
			return m as unknown as Machine;
		}, ...o.session,
	});
	for (const t of ["state", "step", "off", "went-back", "fail", "proven"]) s.addEventListener(t, (e) => {
		const d = (e as CustomEvent).detail as { code?: string; release?: string } | string;
		events.push(`${t} ${typeof d === "string" ? d : d?.code ?? d?.release?.slice(0, 4) ?? ""}`);
	});
	return { host, root, machines, made, events, s, one, record: async () => (await machines.get(record.id))!, async at(n, state = "running") {
		for (const end = performance.now() + 5000; (made.length !== n || s.state !== state) && performance.now() < end;) await settle(5);
		await settle();
	} };
}

/** The name of a new release for the machine of this world. */
export const nameOn = (next: Release, w: World) => digestOf(new TextEncoder().encode(JSON.stringify(onImage(next, w.one.release, "test"))));
