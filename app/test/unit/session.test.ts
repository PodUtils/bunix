// SPDX-License-Identifier: 0BSD
// The controller of a machine without a browser: the host, the storage and
// the machine are stand-ins.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CodedError, type Code } from "../../../mem/src/codes.ts";
import type { Machine, MachineOptions } from "../../../mem/src/machine.ts";
import { Content } from "../../src/content.ts";
import { Machines, type MachineRecord } from "../../src/machines.ts";
import { digestOf, onImage, type Release } from "../../src/release.ts";
import { PROVE, Session, type SessionOptions } from "../../src/session.ts";
import { asRoot, FakeHost, MemCaches, MemDir, release, settle, site, wasm } from "./fakes.ts";

type How = "resumed" | "booted" | "source";

/** A machine that does what the test says. */
class FakeMachine extends EventTarget {
	readonly o: MachineOptions;
	report: { how: How } | null = null;
	state = "running";
	stats = { peakUsed: 100e6, needed: 100e6, sessions: 0, fresh: false, quietSince: 0, jobs: null as string[] | null };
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
		return { stdout: bad === "silent" ? "" : JSON.stringify({ op, ok: !bad, ms: 1, faults: bad ? [{ step: "x", code: "exit", exit: 1 }] : [], cpus: 1, kernel: "7.3" }), stderr: "", exitCode: 0 };
	}
	slow: Promise<void> = Promise.resolve();
	async #do(what: string, state?: string) {
		await this.slow;
		this.did.push(what);
		if (this.fail[what]) throw new CodedError(this.fail[what], what);
		if (state) this.state = state;
		return { bytes: 1, freeze: { bytes: 1 } };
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
	sync = async () => {};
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

interface World {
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

async function world(o: { how?: How[]; newest?: Release; setup?: (m: FakeMachine, n: number) => void; words?: Parameters<typeof release>[0]; fetch?: (f: typeof fetch) => typeof fetch; fresh?: boolean; session?: Partial<SessionOptions> } = {}): Promise<World> {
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
	return { host, machines, made, events, s, one, record: async () => (await machines.get(record.id))!, async at(n, state = "running") {
		for (const end = performance.now() + 5000; (made.length !== n || s.state !== state) && performance.now() < end;) await settle(5);
		await settle();
	} };
}

/** The name of a new release for the machine of this world. */
const nameOn = (next: Release, w: World) => digestOf(new TextEncoder().encode(JSON.stringify(onImage(next, w.one.release, "test"))));

test("a pack that never arrives does not hold up the start, and one that does comes to the running machine", async () => {
	let give: () => void = () => {};
	const w = await world({ fetch: (get) => async (u, i) => {
		if (String(u).endsWith("a.wasm")) await new Promise<void>((r) => (give = r));
		return get(u, i);
	} });
	await w.s.start();
	await settle();
	assert.equal(w.s.state, "running");
	assert.deepEqual(w.made[0]!.packs, []);
	give();
	await settle();
	assert.equal(w.made[0]!.packs.length, 1);
});

test("a pack for another kernel is not even fetched", async () => {
	const asked: string[] = [], w = await world({ fetch: (get) => async (u, i) => (asked.push(String(u)), get(u, i)) });
	w.s.release.systems.test!.packAbi = "another";
	await w.s.start();
	await settle();
	assert.ok(!asked.some((u) => u.endsWith("a.wasm")));
	assert.equal(w.made[0]!.packs.length, 0);
});

test("a new kernel comes only at a clean end, and stays when the guest has answered", async () => {
	const { release: next } = await release({ kernel: "kernel 2" }), w = await world({ newest: next }), name = await nameOn(next, w);
	await w.s.start();
	await settle();
	assert.equal((await w.record()).release, w.one.name, "the start uses the release of the machine");
	// A fault is no clean end.
	w.made[0]!.end("panic", 1);
	await w.at(2);
	assert.equal((await w.record()).release, w.one.name);
	w.made[1]!.end("halt", 2);
	await w.at(3);
	const r = await w.record();
	assert.deepEqual([r.release, r.previous, w.s.release.title], [name, null, "kernel 2"]);
	assert.equal(w.made.length, 3);
	assert.equal(w.made[2]!.o.kernelId, next.systems.test!.kernel);
});

for (const [what, setup, code] of [
	["does not start", (m) => (m.fail.open = "guest-fault"), "guest-fault"],
	["never answers", (m) => (m.bad.ready = "never"), "guest-silent"],
	["gives a wrong answer", (m) => (m.bad.ready = "silent"), "guest-silent"],
	["ends with a fault", (m) => { m.ready = new Promise(() => {}); setTimeout(() => m.end("panic", 1), 5); }, "guest-fault"],
	["ends during its start", (m) => queueMicrotask(() => m.end("panic", 1)), "guest-fault"],
] as [string, (m: FakeMachine) => void, string][]) test(`a new kernel that ${what} goes away, and is not tried again`, async () => {
	const { release: next } = await release({ kernel: "kernel 2" }), w = await world({ newest: next, setup: (m, n) => { if (n === 2) setup(m); } }), name = await nameOn(next, w);
	await w.s.start();
	await settle();
	w.made[0]!.end("halt", 2);
	for (const end = performance.now() + 5000; w.made.length < 2 && performance.now() < end;) await settle(5);
	await settle(30);
	await w.host.pass(PROVE + 2000);
	await w.at(3);
	const r = await w.record();
	assert.deepEqual([r.release, r.previous, r.refused, w.s.state], [w.one.name, null, name, "running"]);
	assert.ok(w.events.includes(`went-back ${code}`), w.events.join(", "));
	w.made[2]!.end("halt", 2);
	await w.at(4);
	assert.equal(w.s.release.title, "kernel 1");
	assert.equal(w.made.length, 4);
});

test("no internet at the first start of a new kernel is no fault of it", async () => {
	const { release: next } = await release({ kernel: "kernel 2" }), w = await world({ newest: next, setup: (m, n) => { if (n === 2) m.fail.open = "content-offline"; } });
	await w.s.start();
	await settle();
	w.made[0]!.end("halt", 2);
	await w.at(2, "failed");
	assert.deepEqual([w.s.state, (await w.record()).refused], ["failed", null]);
	assert.ok((await w.record()).previous, "the old release is still there");
});

test("a copy of the golden machine is used only when it has its own identity", async () => {
	let w = await world({ fresh: true, words: { golden: "golden" }, how: ["source"] });
	await w.s.start();
	await settle();
	assert.equal(w.made[0]!.ran[0], `--mac ${(await w.record()).mac} identity`);
	assert.equal(w.s.state, "running");
	// The guest has not said yet that its boot is complete. The user has a prompt, so the machine is one.
	w = await world({ fresh: true, how: ["booted"], setup: (m) => (m.bad.ready = "never") });
	await w.s.start();
	await settle();
	assert.equal((await w.record()).state, "ready");
	w = await world({ fresh: true, words: { golden: "golden" }, how: ["source"], setup: (m) => (m.bad.identity = "fault") });
	await w.s.start();
	await settle();
	assert.equal(w.s.state, "failed");
	assert.ok(w.made[0]!.did.includes("close"));
	assert.equal((await w.record()).state, "making", "and it is no machine");
});

test("a guest that is not ready for a save is not saved, and runs on", async () => {
	const w = await world({ setup: (m) => { m.bad.checkpoint = m.bad.suspend = "fault"; } }), m = () => w.made[0]!;
	await w.s.start();
	await settle();
	await assert.rejects(w.s.keep(), { code: "guest-refused" });
	await assert.rejects(w.s.sleep(), { code: "guest-refused" });
	assert.equal(w.s.state, "running");
	assert.ok(!m().did.some((x) => ["compact", "freeze", "suspend"].includes(x)));
	assert.ok(!m().ran.some((x) => x.endsWith("resume")), "the guest has undone it by itself");
});

test("a save that fails after the guest was ready is undone in the guest", async () => {
	const w = await world({ setup: (m) => (m.fail.suspend = "task-stopped") });
	await w.s.start();
	await settle();
	await assert.rejects(w.s.sleep(), { code: "task-stopped" });
	assert.deepEqual([w.s.state, w.made[0]!.ran.at(-1)], ["running", "--same-network resume"]);
});

test("a hidden and quiet machine sleeps, and wakes when somebody looks", async () => {
	const w = await world({ session: { times: { sleepAfter: 60_000 } } });
	await w.s.start();
	await settle();
	w.made[0]!.stats.quietSince = w.host.now();
	await w.host.pass(200_000);
	assert.deepEqual([w.s.state, w.made[0]!.state], ["running", "parked"], "it is visible");
	const ran = w.made[0]!.ran.length;
	w.host.show(false);
	await w.host.pass(70_000);
	assert.equal(w.s.state, "asleep");
	assert.equal(w.made[0]!.ran.length, ran, "a parked guest does not wake to go to sleep");
	w.host.show(true);
	await settle();
	assert.equal(w.s.state, "running");
	assert.equal(w.made[0]!.ran.at(-1), "--same-network resume");
});

test("a restart of the page starts again, a power off does not", async () => {
	const w = await world();
	await w.s.start();
	await settle();
	await w.s.restart(1024);
	assert.equal(w.made[0]!.ran.at(-1), "stop");
	w.made[0]!.end("halt", 0);
	await w.at(2);
	assert.equal(w.made.length, 2);
	assert.equal(w.made[1]!.o.boot!.memoryMiB, 1024);
	await w.s.powerOff();
	w.made[1]!.end("halt", 0);
	await w.at(2, "off");
	assert.deepEqual([w.made.length, w.s.state], [2, "off"]);
});

test("the tab is asked for the machine in the middle of a save", async () => {
	const w = await world();
	await w.s.start();
	await settle();
	const m = w.made[0]!;
	let go: () => void = () => {};
	m.slow = new Promise((r) => (go = r));
	const sleep = w.s.sleep(), leave = w.s.leave();
	await settle();
	assert.ok(!m.did.includes("close"), "it waits for the save");
	go();
	await Promise.all([sleep, leave]);
	assert.deepEqual(m.did.slice(-2), ["suspend", "close"]);
	assert.equal(w.s.state, "gone");
});

test("a machine that cannot be saved for another tab stays and runs on, until the user allows the loss", async () => {
	for (const setup of [(m: FakeMachine) => void (m.bad.suspend = "fault"), (m: FakeMachine) => void (m.fail.suspend = "disk-full")]) {
		const w = await world({ setup: (m) => { setup(m); m.sync = async () => { throw new CodedError("state", "off"); }; } });
		await w.s.start();
		await settle();
		const m = w.made[0]!;
		await assert.rejects(w.s.leave());
		await settle();
		assert.deepEqual([w.s.state, w.s.machine === (m as unknown as Machine), m.did.includes("close")], ["running", true, false]);
		// It is a machine as before: it can be saved, and it wakes.
		m.bad = {};
		m.fail = {};
		await w.s.sleep();
		w.s.write("x");
		await settle();
		assert.equal(w.s.state, "running");
		m.fail.suspend = "disk-full";
		await w.s.leave(true);
		assert.deepEqual([m.did.at(-1), w.s.state], ["close", "gone"]);
	}
});

test("another tab wants the machine while it starts: it gets it after the start, with a save, and at once if the user allows the loss", async () => {
	for (const lose of [false, true]) {
		let go: () => void = () => {};
		const w = await world({ session: { open: async (x) => {
			const m = new FakeMachine(x);
			w.made.push(m);
			x.onCreate?.(m as unknown as Machine);
			await new Promise<void>((r) => (go = r));
			m.report = { how: "resumed" };
			return m as unknown as Machine;
		} } });
		void w.s.start();
		await settle();
		const leave = w.s.leave(lose);
		await settle();
		assert.equal(w.s.state, lose ? "gone" : "starting");
		go();
		await leave;
		assert.deepEqual([w.made[0]!.did.includes("suspend"), w.made[0]!.did.at(-1), w.s.state], [!lose, "close", "gone"]);
	}
});

test("a key during a hand-over does not wake the saved machine", async () => {
	const w = await world();
	await w.s.start();
	await settle();
	const m = w.made[0]!;
	let go: () => void = () => {};
	m.slow = new Promise((r) => (go = r));
	const leave = w.s.leave();
	await settle();
	w.s.write("x");
	go();
	await leave;
	await settle();
	assert.deepEqual(m.did.slice(-2), ["suspend", "close"]);
});

test("a guest that ends in the middle of an operation does not block the next ones", async () => {
	const w = await world({ setup: (m, n) => { if (n === 1) m.bad.checkpoint = "never"; } });
	await w.s.start();
	await settle();
	const keep = assert.rejects(w.s.keep(), { code: "state" });
	await settle();
	w.made[0]!.end("panic", 1);
	await keep;
	await w.at(2);
	await w.s.leave();
	assert.deepEqual([w.made[1]!.did.slice(-2), w.s.state], [["suspend", "close"], "gone"]);
});

test("the guest does one operation at a time: a power off waits for the end of the last one", async () => {
	const w = await world({ how: ["resumed"] }), m = () => w.made[0]!;
	let go: () => void = () => {}, running = 0, most = 0;
	await w.s.start();
	const exec = m().exec.bind(m());
	m().exec = async (p) => {
		most = Math.max(most, ++running);
		if (p.args!.at(-1) === "checkpoint") await new Promise<void>((r) => (go = r));
		return exec(p).finally(() => running--);
	};
	await settle();
	const keep = w.s.keep();
	await settle();
	const off = w.s.powerOff();
	await settle();
	assert.notEqual(m().ran.at(-1), "stop");
	go();
	await Promise.all([keep, off]);
	assert.deepEqual([m().ran.at(-1), most], ["stop", 1]);
});

test("a new release that waited while the machine was erased or moved is not written any more", async () => {
	for (const erase of [true, false]) {
		const { release: next } = await release({ kernel: "kernel 2" }), w = await world({ newest: next }), hold = w.s.o.content.hold.bind(w.s.o.content);
		let go: () => void = () => {};
		w.s.o.content.hold = async (fn) => {
			await new Promise<void>((r) => (go = r));
			return hold(fn);
		};
		await w.s.start();
		await settle();
		w.made[0]!.end("halt", 0);
		await settle();
		let ended = false;
		const end = w.s.end().then(() => (ended = true));
		await settle();
		assert.equal(ended, false, "the end waits for the write");
		const before = await w.record();
		if (erase) await w.machines.remove(before.id);
		go();
		await end;
		assert.deepEqual(await w.machines.get(before.id), erase ? null : before);
		assert.equal((await w.machines.list()).length, erase ? 0 : 1);
		await assert.rejects(w.s.set({ memoryMiB: 512 }), { code: "state" });
	}
});

test("a new release that fails when the old one is gone ends with the fault, and not with start after start", async () => {
	const { release: next } = await release({ kernel: "kernel 2" }), w = await world({ newest: next, setup: (m, n) => { if (n > 1) m.fail.open = "guest-fault"; } });
	await w.s.start();
	await settle();
	const read = w.machines.release.bind(w.machines);
	w.machines.release = async (id, which) => (which === "previous" ? null : read(id, which));
	w.made[0]!.end("halt", 2);
	await w.at(2, "failed");
	await settle(60);
	assert.deepEqual([w.made.length, w.s.state, w.events.filter((e) => e.startsWith("went-back"))], [2, "failed", []]);
});

test("the session ends while the kernel is on its way: no machine starts", async () => {
	let go: () => void = () => {};
	const w = await world({ fetch: (get) => async (u, i) => {
		if (String(u).endsWith("unkernel.wasm")) await new Promise<void>((r) => (go = r));
		return get(u, i);
	} });
	const start = w.s.start();
	await settle();
	w.s.end();
	go();
	await start;
	await settle();
	assert.deepEqual([w.made.length, w.s.state], [0, "gone"]);
});

/** What the page did with the machine, without the input. */
const saves = (m: FakeMachine) => m.did.filter((x) => ["park", "compact", "freeze", "resume", "suspend"].includes(x));
const calm = async (w: World, ms: number) => {
	w.made.at(-1)!.stats.quietSince = w.host.now();
	await w.host.pass(ms);
};

test("a quiet machine is saved and stands still until the user needs it, also when only its memory has changed", async () => {
	const w = await world();
	await w.s.start();
	await settle();
	const m = w.made[0]!, asked = () => m.ran.filter((x) => x === "checkpoint").length;
	await calm(w, 30_000);
	assert.deepEqual([saves(m), m.state, w.s.state, asked()], [["park"], "parked", "running", 1]);
	// The user types in an editor: the disks are as they were.
	w.s.write("a line");
	assert.equal(m.state, "running");
	await calm(w, 30_000);
	assert.deepEqual([saves(m), asked()], [["park", "park"], 1], "the guest does not write all that it has before each save");
	w.s.write("a line");
	w.host.show(false);
	await calm(w, 4000);
	assert.deepEqual([saves(m).length, asked()], [3, 2], "but when the page gets hidden");
});

test("a machine with a job of the user goes on after each save", async () => {
	const w = await world();
	await w.s.start();
	await settle();
	const m = w.made[0]!;
	m.stats.jobs = ["make running"];
	await calm(w, 30_000);
	assert.deepEqual([saves(m), m.state], [["freeze", "resume"], "running"]);
});

test("a save that something stopped is tried again soon, and one that failed after some time", async () => {
	for (const [code, least, most] of [["save-cancelled", 4, 7], ["device-busy", 1, 2]] as const) {
		const w = await world({ setup: (m) => (m.fail.park = code) });
		await w.s.start();
		await settle();
		await calm(w, 14_000);
		const n = saves(w.made[0]!).length;
		assert.ok(n >= least && n <= most, `${code}: ${n} tries`);
		assert.equal(w.s.state, "running");
	}
});

test("a guest that stood still for long looks at its network again, and one time only", async () => {
	const w = await world(), resumed = () => w.made[0]!.ran.filter((x) => x.endsWith("resume")).length;
	await w.s.start();
	await settle();
	await calm(w, 60_000);
	w.s.write("x");
	await w.host.pass(3000);
	assert.equal(resumed(), 0, "a short time is no reason");
	await calm(w, 20 * 60_000);
	assert.equal(w.made[0]!.state, "parked");
	w.made[0]!.wake("network");
	await w.host.pass(3500);
	assert.equal(resumed(), 1);
	await calm(w, 60_000);
	assert.equal(resumed(), 1);
});

test("a parked machine goes to another tab as it is", async () => {
	const w = await world();
	await w.s.start();
	await settle();
	const m = w.made[0]!;
	await calm(w, 10_000);
	const ran = m.ran.length;
	await w.s.leave();
	assert.deepEqual([m.ran.length, saves(m).at(-1), m.did.at(-1), w.s.state], [ran, "suspend", "close", "gone"]);
});

test("after the end nothing starts again: in a clean stop, in the first start, and in the way back from a new kernel", async () => {
	// The user turned Linux off or restarted it, and another tab took the machine at the same moment.
	const { release: next } = await release({ kernel: "kernel 2" }), w = await world({ newest: next });
	await w.s.start();
	await settle();
	w.made[0]!.end("halt", 2);
	w.s.end();
	await settle(60);
	assert.deepEqual([w.made.length, w.s.state], [1, "gone"]);

	const f = await world({ fresh: true }), made = f.machines.made.bind(f.machines);
	f.machines.made = async (r) => {
		f.s.end();
		return made(r);
	};
	await f.s.start();
	await settle(60);
	assert.equal(f.s.state, "gone");

	const b = await world({ newest: next, setup: (m, n) => { if (n === 2) m.fail.open = "guest-fault"; } }), back = b.machines.goBack.bind(b.machines);
	b.machines.goBack = async (r) => {
		b.s.end();
		return back(r);
	};
	await b.s.start();
	await settle();
	b.made[0]!.end("halt", 2);
	await settle(80);
	assert.deepEqual([b.made.length, b.s.state], [2, "gone"]);
});

test("a hidden page writes the disk only when the last save is not good", async () => {
	const w = await world(), synced: number[] = [];
	await w.s.start();
	await settle();
	const m = w.made[0]! as FakeMachine & { sync: () => Promise<void> };
	m.sync = async () => void synced.push(1);
	Object.assign(m.stats, { saved: true });
	w.host.show(false);
	assert.equal(synced.length, 0);
	w.host.show(true);
	Object.assign(m.stats, { saved: false });
	w.host.show(false);
	assert.equal(synced.length, 1);
});

test("the rest of the image does not arrive after a trial: the machine runs on", async () => {
	const { release: newest } = await release({ kernel: "kernel 2" }), w = await world({ newest, setup: (m) => (m.fail["fetch-rest"] = "content-missing") });
	await w.s.start();
	await w.at(1);
	w.made[0]!.end("halt", 2);
	await w.at(2);
	await settle();
	assert.ok(w.made[1]!.did.includes("fetch-rest"));
	assert.equal(w.s.state, "running");
	assert.equal(w.made.length, 2);
	assert.ok(!w.events.some((e) => e.startsWith("went-back") || e.startsWith("fail")), w.events.join());
	assert.equal((await w.record()).previous, null);
});

test("a trial fails and the old release is gone: one fault, and no start without an end", async () => {
	const { release: newest } = await release({ kernel: "kernel 2" }), w = await world({ newest, setup: (m, n) => { if (n > 1) m.fail.open = "guest-fault"; } });
	w.machines.goBack = async (r) => r;
	await w.s.start();
	await w.at(1);
	w.made[0]!.end("halt", 2);
	await w.at(2, "failed");
	assert.deepEqual([w.made.length, w.events.filter((e) => e.startsWith("fail")), w.events.some((e) => e.startsWith("went-back"))], [2, ["fail guest-fault"], false]);
});
