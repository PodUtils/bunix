// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { SavePlan, SAVES } from "../src/plan.ts";

test("a busy guest gets its first periodic checkpoint without input or traffic", () => {
	const plan = new SavePlan(), checkpoints: number[] = [];
	const start = 1_000_000;
	const stats = { sessions: 0, quietSince: null, networkSince: null, jobs: undefined, fresh: false, needed: 0, peakUsed: 0 };
	for (let elapsed = 0; elapsed <= 5 * SAVES.keepEvery; elapsed += 500) {
		const step = plan.next({ now: start + elapsed, hiddenSince: 0, typedAt: 0, stats });
		if (!step) continue;
		assert.equal(step, "keep");
		checkpoints.push(elapsed);
		plan.wrote(1024, step);
	}
	assert.deepEqual(checkpoints, [1, 2, 3, 4, 5].map(n => n * SAVES.keepEvery));
});

test("the early job check respects write limits, retry delays and active work", () => {
	const start = 10_000, typedAt = start + 1000;
	const busy = { sessions: 1, quietSince: null, networkSince: null, jobs: undefined, fresh: false, needed: 0, peakUsed: 0 };
	for (const condition of ["budget", "retry", "job", "unknown", "network", "idle"]) {
		const plan = new SavePlan({ burst: 10, hour: 0 });
		plan.next({ now: start, hiddenSince: 0, typedAt: 0, stats: busy });
		if (condition === "budget") plan.wrote(11, "keep");
		if (condition === "retry") plan.wrote(null);
		assert.equal(plan.next({ now: typedAt, hiddenSince: 0, typedAt, stats: busy }), null);
		const stats = {
			...busy, sessions: 0, networkSince: condition === "network" ? typedAt : null,
			jobs: condition === "job" ? ["make running"] : condition === "unknown" ? null : undefined,
		};
		const at = (elapsed: number) => plan.next({ now: typedAt + elapsed, hiddenSince: 0, typedAt, stats });
		assert.equal(at(SAVES.quietFirst - 1), null, condition);
		assert.equal(at(SAVES.quietFirst), condition === "network" ? "keep" : condition === "idle" ? "park" : null, condition);
		if (condition === "idle") {
			assert.equal(at(SAVES.quietFirst + 1), null, "a refused probe does not run on every sample");
			assert.equal(at(SAVES.quietVisible), "keep", "the regular checkpoint is still due");
		}
	}
});
