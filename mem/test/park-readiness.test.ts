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
