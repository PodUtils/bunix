// SPDX-License-Identifier: 0BSD
// The saves of a machine that runs, its sleep, and its way to another tab.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CodedError } from "../../../mem/src/codes.ts";
import type { Machine } from "../../../mem/src/machine.ts";
import { settle } from "./fakes.ts";
import { FakeMachine, world, type World } from "./session-world.ts";

/** Before the first save of a page that got hidden, the guest must write all that it has. */
const hide = (w: World) => {
	w.host.time++;
	w.host.show(false);
};

test("a guest that is not ready for a save is not saved, and runs on", async () => {
	const w = await world({ setup: (m) => { m.bad.checkpoint = m.bad.suspend = "fault"; } }), m = () => w.made[0]!;
	await w.s.start();
	await settle();
	hide(w);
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

test("something needs the guest in the moment of a hand-over: the machine is saved a moment later, and moves", async () => {
	for (const times of [2, 9]) {
		const w = await world();
		await w.s.start();
		await settle();
		const m = w.made[0]!, suspend = m.suspend;
		let n = 0;
		m.suspend = () => (n++ < times ? Promise.reject(new CodedError("save-cancelled", "something needs the guest")) : suspend());
		if (times > 5) await assert.rejects(w.s.leave(), { code: "save-cancelled" }, "not for ever");
		else await w.s.leave();
		assert.deepEqual([n, w.s.state], times > 5 ? [5, "running"] : [3, "gone"]);
	}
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
	hide(w);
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
	hide(w);
	const keep = w.s.keep();
	await settle();
	const off = w.s.powerOff();
	await settle();
	assert.notEqual(m().ran.at(-1), "stop");
	go();
	await Promise.all([keep, off]);
	assert.deepEqual([m().ran.at(-1), most], ["stop", 1]);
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
	assert.deepEqual([saves(m), m.state, w.s.state, asked()], [["park"], "parked", "running", 0], "nothing comes before the first save");
	// The user types in an editor: the disks are as they were.
	w.s.write("a line");
	assert.equal(m.state, "running");
	await calm(w, 30_000);
	assert.deepEqual([saves(m), asked()], [["park", "park"], 0], "the guest does not write all that it has before each save");
	w.s.write("a line");
	w.host.show(false);
	await calm(w, 4000);
	assert.deepEqual([saves(m).length, asked()], [3, 1], "but when the page gets hidden");
});

test("no save of the memory begins while a file of the machine is written", async () => {
	const w = await world();
	await w.s.start();
	await settle();
	const m = w.made[0]!, ask = m.ask.bind(m);
	let written = () => {};
	m.ask = ((what: string, o?: unknown) => (what === "save-to" ? new Promise<void>((r) => (written = r)) : ask(what as never))) as typeof m.ask;
	const done = w.s.saveTo({} as never);
	await calm(w, 60_000);
	assert.deepEqual(saves(m), [], "a new worker, or the end of this one, would cut the file");
	written();
	assert.equal(await done, true);
	await calm(w, 30_000);
	assert.deepEqual(saves(m), ["park"], "and after it the machine is saved as always");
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
	for (const [code, least, most] of [["save-cancelled", 8, 14], ["device-busy", 1, 2]] as const) {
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

test("a hidden page writes the disk only when the last save is not good", async () => {
	const w = await world(), synced: number[] = [];
	await w.s.start();
	await settle();
	const m = w.made[0]!;
	m.sync = async () => synced.push(1) > 0;
	Object.assign(m.stats, { saved: true });
	w.host.show(false);
	assert.equal(synced.length, 0);
	w.host.show(true);
	Object.assign(m.stats, { saved: false });
	w.host.show(false);
	assert.equal(synced.length, 1);
});

test("the user asks for a safe state while a job runs: the machine is saved, and the job goes on", async () => {
	const w = await world({ setup: (m) => { m.fail.park = "guest-works"; Object.assign(m.stats, { saved: true }); } });
	await w.s.start();
	await settle();
	await w.s.secure(1);
	assert.deepEqual([saves(w.made[0]!), w.made[0]!.state], [["park", "freeze", "resume"], "running"]);
});

test("the network of a start moves for a moment: Linux stands still at the first quiet moment after it", async () => {
	const w = await world();
	await w.s.start();
	await settle();
	const m = w.made[0]!, stats = m.stats as { networkSince?: number | null; quietSince: number | null };
	Object.assign(stats, { networkSince: w.host.now(), quietSince: null });
	await w.host.pass(1000);
	assert.deepEqual(saves(m), ["freeze", "resume"], "a save, and Linux goes on");
	stats.networkSince = null;
	await calm(w, 1500);
	assert.deepEqual([saves(m), m.state], [["freeze", "resume", "park"], "parked"]);
});

test("Linux works without a pause after its boot: the first save comes all the same", async () => {
	const w = await world();
	await w.s.start();
	await settle();
	const m = w.made[0]!, stats = m.stats as { quietSince: number | null };
	stats.quietSince = null;
	await w.host.pass(4000);
	assert.deepEqual(saves(m), []);
	await w.host.pass(2500);
	assert.deepEqual([saves(m), m.state], [["freeze", "resume"], "running"]);
});

test("a busy return waits for a pause in input and has a deadline", async () => {
	for (const pause of [false, true]) {
		const w = await world({ how: ["resumed"] });
		await w.s.start();
		await settle();
		const m = w.made[0]!;
		Object.assign(m.stats, { quietSince: null, jobs: undefined });
		for (let i = 0; i < 7; i++) {
			w.s.write("x");
			await w.host.pass(1000);
		}
		assert.deepEqual(saves(m), [], "input still comes each second");
		for (let i = 0; i < (pause ? 2 : 3); i++) {
			if (!pause) w.s.write("x");
			await w.host.pass(1000);
		}
		assert.deepEqual(saves(m), ["freeze", "resume"]);
	}
});

test("a background wake is saved within one second of the work ending", async () => {
	for (const why of ["event", "network"]) {
		const w = await world();
		await w.s.start();
		await settle();
		const m = w.made[0]!;
		await calm(w, 8000);
		m.wake(why);
		m.stats.sessions = 1;
		await w.host.pass(500);
		assert.equal(m.state, "running", "the page still uses Linux");
		m.stats.sessions = 0;
		Object.assign(m.stats, { quietSince: null, jobs: undefined });
		await w.host.pass(500);
		assert.equal(m.state, "parked", "park checks the current jobs");
		w.s.write("more");
		await calm(w, 1000);
		assert.equal(m.state, "running", "the user woke Linux");
	}
});

test("a job or network traffic that started at a wake can go on", async () => {
	for (const stats of [{ jobs: ["make"] }, { networkSince: 1_000_000 }, { jobs: null }]) {
		const w = await world();
		await w.s.start();
		await settle();
		const m = w.made[0]!;
		await calm(w, 8000);
		m.wake("network");
		Object.assign(m.stats, stats);
		await w.host.pass(1000);
		assert.equal(m.state, "running");
	}
});
