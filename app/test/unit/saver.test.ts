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

test("another tab wants the machine while it starts: it gets it after the start, with a save, and at once if the user allows the loss", { timeout: 5000 }, async () => {
	for (const lose of [false, true]) {
		const opened = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
		const w = await world({ session: { open: async (x) => {
			const m = new FakeMachine(x);
			w.made.push(m);
			x.onCreate?.(m as unknown as Machine);
			opened.resolve();
			await resume.promise;
			m.report = { how: "resumed" };
			return m as unknown as Machine;
		} } });
		void w.s.start();
		await opened.promise;
		const leave = w.s.leave(lose);
		await settle();
		assert.equal(w.s.state, lose ? "gone" : "starting");
		resume.resolve();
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
	await settle();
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
function refusePark(m: FakeMachine, fault: CodedError): void {
	m.park = async () => { m.did.push("park"); throw fault; };
}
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

test("the automation switch controls idle and close-time saves while an explicit save remains available", async () => {
	for (const auto of [false, true]) {
		const w = await world({ session: { auto } });
		await w.s.start();
		await settle();
		const m = w.made[0]!;
		let closeSaves = 0;
		Object.assign(m, { saveNow: () => { closeSaves++; return true; } });
		w.s.write("echo kept");
		await calm(w, 6000);
		assert.deepEqual(saves(m), auto ? ["park"] : []);
		assert.equal(w.s.saveNow(100), true);
		assert.equal(closeSaves, auto ? 1 : 0);
		if (!auto) {
			await w.s.keep("keep");
			assert.deepEqual(saves(m), ["freeze", "resume"]);
			assert.equal(m.state, "running");
		}
		await w.s.end();
	}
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

test("a resumed machine with a busy guest gets a checkpoint before the user types", async () => {
	const w = await world({ how: ["resumed"], session: { times: { keepEvery: 10_000 } }, setup: m => {
		Object.assign(m.stats, { quietSince: null, networkSince: null, jobs: undefined });
	} });
	await w.s.start();
	await settle();
	assert.equal(w.s.typed, false);
	await w.host.pass(11_000);
	await settle();
	const m = w.made[0]!;
	assert.deepEqual(saves(m), ["freeze", "resume"]);
	assert.equal(m.state, "running");
});

test("a disk write after a running checkpoint gives the saved input one new park check", async () => {
	for (const job of [false, true]) {
		const w = await world();
		await w.s.start();
		await settle();
		const m = w.made[0]!;
		Object.assign(m.stats, { quietSince: null, networkSince: w.host.now(), jobs: ["download"] });
		w.s.write("echo kept");
		await w.host.pass(4000);
		await settle();
		assert.deepEqual(saves(m), ["freeze", "resume"]);
		Object.assign(m.stats, { saved: true, networkSince: null, jobs: undefined });
		await w.host.pass(1000);
		assert.deepEqual(saves(m), ["freeze", "resume"], "the existing checkpoint still matches");
		if (job) m.fail.park = "guest-works";
		Object.assign(m.stats, { saved: false });
		await w.host.pass(500);
		await settle();
		assert.deepEqual(saves(m), ["freeze", "resume", "park"]);
		assert.equal(m.state, job ? "running" : "parked");
		if (job) {
			await w.host.pass(2500);
			assert.deepEqual(saves(m), ["freeze", "resume", "park"], "one live job check for the stale save");
		}
	}
});

test("a due input checkpoint checks missing and empty job samples", async () => {
	for (const busy of [false, true]) for (const job of [false, true]) {
		const w = await world();
		await w.s.start();
		await settle();
		const m = w.made[0]!;
		if (job) m.fail.park = "guest-works";
		w.s.write("echo saved");
		Object.assign(m.stats, { quietSince: null, jobs: undefined, networkSince: null });
		await w.host.pass(3500);
		assert.deepEqual(saves(m), []);
		if (busy) m.stats.jobs = []; else m.stats.quietSince = w.host.now();
		await w.host.pass(500);
		await settle();
		assert.deepEqual(saves(m), job ? ["park", "freeze", "resume"] : ["park"]);
		assert.equal(m.state, job ? "running" : "parked");
	}
});

test("the first idle sample after input can start a save before the job list arrives", async () => {
	for (const job of [false, true]) {
		const w = await world();
		await w.s.start();
		await settle();
		const m = w.made[0]!;
		Object.assign(m.stats, { sessions: 0, quietSince: null, networkSince: null, jobs: undefined });
		if (job) m.fail.park = "guest-works";
		w.s.write("echo kept");
		await w.host.pass(1000);
		assert.deepEqual(saves(m), []);
		m.stats.quietSince = w.host.now() + 500;
		await w.host.pass(500);
		await settle();
		assert.deepEqual(saves(m), ["park"]);
		assert.equal(m.state, job ? "running" : "parked");
		if (job) {
			await w.host.pass(2000);
			assert.deepEqual(saves(m), ["park"], "one early check for this input");
			m.stats.jobs = ["make running"];
			await w.host.pass(500);
			await settle();
			assert.deepEqual(saves(m), ["park", "freeze", "resume"]);
		}
	}
});

test("input during a page program gets a chance to park as soon as that program ends", async () => {
	for (const job of [false, true]) {
		const w = await world();
		await w.s.start();
		await settle();
		const m = w.made[0]!;
		Object.assign(m.stats, { sessions: 1, quietSince: null, networkSince: null, jobs: undefined });
		if (job) m.fail.park = "guest-works";
		w.s.write("echo kept");
		await w.host.pass(1500);
		assert.deepEqual(saves(m), [], "the page program still owns its pipes");
		m.stats.sessions = 0;
		await w.host.pass(500);
		await settle();
		assert.deepEqual(saves(m), ["park"], "ask the guest before the next periodic job sample");
		assert.equal(m.state, job ? "running" : "parked");
		if (job) {
			m.stats.jobs = ["make running"];
			await w.host.pass(1500);
			assert.deepEqual(saves(m), ["park"], "a busy guest waits for its running checkpoint");
			await w.host.pass(500);
			await settle();
			assert.deepEqual(saves(m), ["park", "freeze", "resume"]);
		}
	}
});

test("when a page program ends after the checkpoint is due, check jobs before resuming the guest", async () => {
	for (const frame of [false, true]) {
		const w = await world();
		await w.s.start();
		await settle();
		const m = w.made[0]!;
		w.s.write("echo saved");
		Object.assign(m.stats, { sessions: 1, quietSince: null, jobs: undefined, networkSince: null });
		await w.host.pass(6500);
		assert.deepEqual(saves(m), []);
		m.stats.sessions = 0;
		if (frame) refusePark(m, new CodedError("save-cancelled", "network"));
		await w.host.pass(500);
		await settle();
		assert.deepEqual(saves(m), frame ? ["park", "freeze", "resume"] : ["park"]);
		assert.equal(m.state, frame ? "running" : "parked");
	}
});

test("a completed traffic burst does not force a running save after the page releases the guest", async () => {
	for (const moving of [false, true]) {
		const w = await world();
		await w.s.start();
		await settle();
		const m = w.made[0]!, start = w.host.now();
		Object.assign(m.stats, { sessions: 1, quietSince: null, networkSince: start, frames: 10, jobs: undefined });
		w.s.write("echo kept");
		await w.host.pass(2500);
		assert.deepEqual(saves(m), []);
		Object.assign(m.stats, { sessions: 0, quietSince: w.host.now(), frames: moving ? 12 : 10 });
		await w.host.pass(500);
		await settle();
		assert.deepEqual(saves(m), moving ? ["freeze", "resume"] : ["park"]);
		assert.equal(m.state, moving ? "running" : "parked");
	}
});

test("traffic keeps running and a new page session takes priority over a checkpoint", async () => {
	for (const traffic of [true, false]) {
		const w = await world();
		await w.s.start();
		await settle();
		const m = w.made[0]!;
		const park = m.park;
		m.fail.park = "guest-works";
		m.park = async () => {
			m.stats.sessions = 1;
			return park();
		};
		w.s.write("echo saved");
		Object.assign(m.stats, { quietSince: null, jobs: undefined, networkSince: traffic ? w.host.now() : null });
		await w.host.pass(3500);
		m.stats.quietSince = w.host.now();
		await w.host.pass(500);
		await settle();
		assert.deepEqual(saves(m), traffic ? ["freeze", "resume"] : ["park"]);
		assert.equal(m.state, "running");
	}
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

test("a guest that stays awake after a long park checks its network once", async () => {
	const w = await world(), resumed = () => w.made[0]!.ran.filter((x) => x.endsWith("resume")).length;
	await w.s.start();
	await settle();
	await calm(w, 60_000);
	w.s.write("x");
	await w.host.pass(3000);
	assert.equal(resumed(), 0, "a short time is no reason");
	await calm(w, 20 * 60_000);
	assert.equal(w.made[0]!.state, "parked");
	w.made[0]!.stats.jobs = ["download"];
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
	assert.deepEqual([ran, m.ran.length, saves(m).at(-1), m.did.at(-1), w.s.state], [ran, ran, "suspend", "close", "gone"]);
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
for (const why of ["job", "network", "event"] as const) {
	test(`request a safe state when park stops for ${why}`, async () => {
		const w = await world();
		await w.s.start();
		await settle();
		const m = w.made[0]!;
		refusePark(m, new CodedError(why === "job" ? "guest-works" : "save-cancelled", why));
		m.refresh = async () => ({ ...m.stats, saved: m.did.includes("freeze") });
		if (why === "event") await assert.rejects(w.s.secure(0, 1), { code: "snapshot-old" });
		else await w.s.secure(0, 1);
		assert.deepEqual(saves(m), why === "event" ? ["park"] : ["park", "freeze", "resume"]);
		assert.equal(m.state, "running");
	});
}
