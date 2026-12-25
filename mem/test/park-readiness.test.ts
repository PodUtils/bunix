// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import test from "node:test";
import { CodedError } from "../src/codes.ts";
import { Saver, type Saved } from "../../app/src/saver.ts";
import type { AllowsSave } from "../src/plan.ts";

test("a cold guest can checkpoint before login and park after login", async () => {
	let now = 10_000, ready = false;
	const calls: string[] = [];
	const stats = { sessions: 0, frames: 0, networkSince: null, quietSince: 0 as number | null,
		jobs: [] as string[] | undefined, fresh: false, peakUsed: 100, needed: 100 };
	const machine = {
		state: "running", refresh: async () => stats,
		freeze: async () => { calls.push("freeze"); return { bytes: 10 }; },
		resume: async () => { calls.push("resume"); },
		park: async () => { calls.push("park"); return { bytes: 10 }; },
	};
	const saver = new Saver({
		state: "running", machine, host: { now: () => now, view: { hidden: false } },
		serial: (fn: () => Promise<unknown>) => fn(), log() {},
	} as unknown as Saved);
	const allows: AllowsSave = step => ready || step === "keep";
	saver.started();
	await saver.watch(allows);
	assert.deepEqual(calls, ["freeze", "resume"]);

	// A due input checkpoint can ask for jobs before it parks.
	now++;
	saver.typed();
	now += 4500;
	stats.jobs = undefined;
	stats.quietSince = null;
	await saver.watch(allows);
	assert.deepEqual(calls, ["freeze", "resume", "freeze", "resume"]);

	ready = true;
	stats.quietSince = now;
	stats.jobs = [];
	now += 500;
	await saver.watch(allows);
	assert.deepEqual(calls, ["freeze", "resume", "freeze", "resume", "park"]);
});

test("a queued automatic park checks readiness again before it stops the guest", async () => {
	const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
	let parks = 0, ready = true;
	const machine = {
		state: "running", refresh: async () => ({
			sessions: 0, frames: 0, networkSince: null, quietSince: 0,
			jobs: [], fresh: false, peakUsed: 100, needed: 100,
		}),
		park: async () => { parks++; return { bytes: 10 }; },
	};
	const saver = new Saver({
		state: "running", machine, host: { now: () => 10_000, view: { hidden: false } },
		ops: { checkpoint: async () => { entered.resolve(); await resume.promise; } },
		serial: (fn: () => Promise<unknown>) => fn(), log() {},
	} as unknown as Saved);
	const automatic = saver.watch(() => ready);
	await entered.promise;
	ready = false;
	resume.resolve();
	await automatic;
	assert.equal(parks, 0);
	await saver.keep("park");
	assert.equal(parks, 1, "the explicit park remains available");
});

test("a parked guest uses the normal sample interval again after input", async () => {
	let now = 10000, parks = 0;
	const machine = {
		state: "running", refresh: async () => ({
			sessions: 0, frames: 0, networkSince: null, quietSince: 0,
			jobs: [], fresh: false, peakUsed: 100, needed: 100,
		}),
		park: async () => { parks++; return { bytes: 10 }; },
	};
	const saver = new Saver({
		state: "running", machine, host: { now: () => now, view: { hidden: false } },
		serial: (fn: () => Promise<unknown>) => fn(), log() {},
	} as unknown as Saved);
	saver.started();
	await saver.watch();
	assert.equal(parks, 1);
	now += 500;
	saver.typed();
	for (let i = 0; i < 8; i++) {
		assert.equal(parks, 1);
		now += 500;
		await saver.watch();
	}
	assert.equal(parks, 2, "four seconds after the last key");
});

test("a slow stream after a traffic burst keeps running until its frame count stops", async () => {
	for (const mode of ["continuing", "counter only", "finished"]) {
		const moving = mode !== "finished";
		let now = 10_000;
		const calls: string[] = [];
		const stats = { sessions: 0, frames: 16, networkSince: 9000 as number | null, quietSince: null as number | null,
			jobs: [] as string[], fresh: false, peakUsed: 100, needed: 100 };
		const machine = {
			state: "running", refresh: async () => stats,
			freeze: async () => { calls.push("keep"); return { bytes: 10 }; },
			resume: async () => {},
			park: async (o?: { idleFrames?: number }) => { calls.push("park at " + o?.idleFrames); return { bytes: 10 }; },
		};
		const saver = new Saver({ machine, state: "running", host: { now: () => now, view: { hidden: false } },
			serial: (fn: () => Promise<unknown>) => fn(), log() {},
		} as unknown as Saved);
		saver.started();
		await saver.watch();
		stats.quietSince = now;
		if (mode === "counter only") stats.networkSince = null;
		for (let i = 0; i < 3; i++) {
			now += 510;
			if (moving) stats.frames++;
			await saver.watch();
		}
		assert.deepEqual(calls, moving ? ["keep"] : ["keep", "park at 16"]);
	}
});

test("the first key after park can get a job check before the CPU is quiet again", async () => {
	let now = 10_000;
	const stats = { sessions: 0, frames: 0, networkSince: null, quietSince: 0 as number | null,
		jobs: [] as string[] | undefined, fresh: false, peakUsed: 100, needed: 100 };
	const calls: string[] = [];
	const machine = {
		state: "running", refresh: async () => stats,
		park: async () => { calls.push("park"); return { bytes: 10 }; },
	};
	const saver = new Saver({ machine, state: "running", host: { now: () => now, view: { hidden: false } },
		serial: (fn: () => Promise<unknown>) => fn(), log() {},
	} as unknown as Saved);
	saver.started();
	await saver.watch();
	assert.deepEqual(calls, ["park"]);
	now += 100;
	saver.typed();
	stats.quietSince = null;
	stats.jobs = undefined;
	now += 499;
	await saver.watch();
	assert.deepEqual(calls, ["park"]);
	now++;
	await saver.watch();
	assert.deepEqual(calls, ["park", "park"]);
});

for (const work of ["idle", "known job", "new job", "moving link", "keep only"]) test("checkpoint a changed disk after wake: " + work, async () => {
	let now = 10_000;
	const stats = { sessions: 0, frames: 0, networkSince: null, quietSince: 0 as number | null,
		jobs: [] as string[] | undefined, fresh: false, saved: false, peakUsed: 100, needed: 100 };
	const calls: string[] = [];
	const machine = {
		state: "running", refresh: async () => stats,
		park: async () => {
			calls.push("park");
			if (work === "new job" && calls.length > 1) throw new CodedError("guest-works", "build");
			return { bytes: 10 };
		},
		freeze: async () => { calls.push("keep"); return { bytes: 10 }; },
		resume: async () => { calls.push("resume"); },
	};
	const session = { machine, state: "running", host: { now: () => now, view: { hidden: false } },
		serial: (fn: () => Promise<unknown>) => fn(), log() {},
	} as unknown as Saved;
	const saver = new Saver(session);
	saver.started();
	saver.typed();
	now += 500;
	await saver.watch();
	assert.deepEqual(calls, ["park"]);
	assert.equal(saver.unsavedInput, false);
	now += 15_000;
	stats.quietSince = null;
	stats.jobs = undefined;
	saver.woke(session.machine!, "event");
	stats.saved = true;
	await saver.watch();
	assert.deepEqual(calls, ["park"], "a wake with a matching disk needs no save yet");
	now += 500;
	stats.saved = false;
	if (work === "known job") stats.jobs = ["build"];
	if (work === "moving link") stats.frames++;
	await saver.watch(step => step !== "park" || work !== "keep only");
	const expected = work === "idle" ? ["park"] : work === "new job" ? ["park", "keep", "resume"] : ["keep", "resume"];
	assert.deepEqual(calls, ["park", ...expected], "the first changed-disk sample needs a new save");
});

for (const how of ["resumed", "booted", "source"]) test("a disk change before the first input after " + how, async () => {
	let now = 10_000;
	const calls: string[] = [];
	const stats = { sessions: 0, frames: 0, networkSince: null, quietSince: null,
		guest: null as object | null, jobs: undefined, fresh: false, saved: false, peakUsed: 100, needed: 100 };
	const machine = {
		state: "running", report: { how }, refresh: async () => stats,
		park: async () => { calls.push("park"); throw new CodedError("guest-works", "build"); },
		freeze: async () => { calls.push("keep"); return { bytes: 10 }; },
		resume: async () => { calls.push("resume"); },
	};
	const saver = new Saver({
		machine, state: "running", host: { now: () => now, view: { hidden: false } },
		serial: (fn: () => Promise<unknown>) => fn(), log() {},
	} as unknown as Saved);
	saver.started();
	const poll = async (allows?: AllowsSave) => { now += 500; await saver.watch(allows); };
	await poll();
	stats.guest = {};
	stats.saved = true;
	await poll();
	stats.saved = false;
	stats.sessions = 1;
	await poll();
	stats.sessions = 0;
	await poll(() => false);
	assert.deepEqual(calls, []);
	await poll();
	const expected = how === "resumed" ? ["park", "keep", "resume"] : [];
	assert.deepEqual(calls, expected);
	await poll();
	assert.deepEqual(calls, expected, "one early checkpoint per return");
});

for (const why of ["network", "job", "event", "session", "disabled"]) test("a due park stops for " + why, async () => {
	let now = 10_000;
	const calls: string[] = [];
	const stats = { sessions: 0, frames: 0, networkSince: null, quietSince: 0,
		jobs: [] as string[], fresh: false, peakUsed: 100, needed: 100 };
	const machine = {
		state: "running", refresh: async () => stats,
		park: async () => {
			calls.push("park");
			if (why === "session") stats.sessions++;
			if (why === "job") throw new CodedError("guest-works", "make");
			throw new CodedError("save-cancelled", why === "event" ? "event" : "network");
		},
		freeze: async () => { calls.push("keep"); return { bytes: 10 }; },
		resume: async () => { calls.push("resume"); },
	};
	const saver = new Saver({
		machine, state: "running", host: { now: () => now, view: { hidden: false } },
		serial: (fn: () => Promise<unknown>) => fn(), log() {},
	} as unknown as Saved);
	saver.started();
	saver.typed();
	now += 4000;
	await saver.watch(step => step !== "keep" || why !== "disabled");
	const fallback = why === "network" || why === "job";
	assert.deepEqual(calls, fallback ? ["park", "keep", "resume"] : ["park"]);
	assert.equal(saver.unsavedInput, !fallback);
});

test("input at the same clock tick as a save keeps its own deadline", async () => {
	let now = 10_000;
	const stats = { sessions: 0, frames: 0, networkSince: null, quietSince: 0 as number | null,
		jobs: [] as string[], fresh: false, peakUsed: 100, needed: 100 };
	const calls: string[] = [];
	const machine = {
		state: "running", refresh: async () => stats,
		park: async () => { calls.push("park"); return { bytes: 10 }; },
		freeze: async () => { calls.push("keep"); return { bytes: 10 }; },
		resume: async () => { calls.push("resume"); },
	};
	const saver = new Saver({ machine, state: "running", host: { now: () => now, view: { hidden: false } },
		serial: (fn: () => Promise<unknown>) => fn(), log() {},
	} as unknown as Saved);
	saver.started();
	await saver.watch();
	assert.deepEqual(calls, ["park"]);
	saver.typed();
	stats.quietSince = null;
	stats.jobs = ["make"];
	now += 3999;
	await saver.watch();
	assert.deepEqual(calls, ["park"]);
	now++;
	await saver.watch();
	assert.deepEqual(calls, ["park", "keep", "resume"]);
	assert.equal(saver.unsavedInput, false);
	now += 4000;
	await saver.watch();
	assert.deepEqual(calls, ["park", "keep", "resume"]);
});
