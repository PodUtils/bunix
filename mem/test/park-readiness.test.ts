// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import test from "node:test";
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
			park: async () => { calls.push("park"); return { bytes: 10 }; },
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
		assert.deepEqual(calls, moving ? ["keep"] : ["keep", "park"]);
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
