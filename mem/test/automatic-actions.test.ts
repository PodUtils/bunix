// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { SavePlan, SAVES, type Facts, type Step } from "../src/plan.ts";

type Action = Exclude<Step, null>;
const start = 100_000;
const idle: Facts["stats"] = { quietSince: start, networkSince: null, jobs: [], sessions: 0, fresh: false, peakUsed: 200e6, needed: 90e6 };

function fixture(...actions: Action[]) {
	const enabled = new Set(actions), plan = new SavePlan({ sleepAfter: 10_000 });
	const next = (elapsed: number, stats: Partial<Facts["stats"]> = {}, hidden = false) =>
		plan.next({ now: start + elapsed, typedAt: 0, hiddenSince: hidden ? start : 0, stats: { ...idle, ...stats } }, step => enabled.has(step));
	return { enabled, plan, next };
}

test("declining every automatic operation leaves idle, busy and hidden guests alone", () => {
	const { next } = fixture();
	assert.equal(next(500), null);
	assert.equal(next(20_000, { jobs: ["make"] }), null);
	assert.equal(next(2 * SAVES.keepEvery, { quietSince: null, networkSince: start }), null);
	assert.equal(next(3 * SAVES.keepEvery, { fresh: true }, true), null);
});

test("running checkpoints can be selected without parking, sleeping or renewing", () => {
	const { next, plan } = fixture("keep");
	assert.equal(next(500), "keep");
	plan.wrote(1024, "keep");
	assert.equal(next(20_000, {}, true), null);
	assert.equal(next(500 + SAVES.keepEvery, { jobs: ["make"] }), "keep");
});

test("park alone waits for idle and leaves a parked guest in memory", () => {
	const { next, plan } = fixture("park");
	assert.equal(next(500, { jobs: ["make"] }), null);
	assert.equal(next(1000), "park");
	plan.wrote(1024, "park");
	assert.equal(next(20_000, { fresh: true }, true), null);
});

test("renew alone needs reclaimable memory and observes its interval", () => {
	const { next, plan } = fixture("renew");
	assert.equal(next(500, { needed: idle.peakUsed }), null);
	assert.equal(next(1000), "renew");
	plan.wrote(1024, "renew");
	assert.equal(next(20_000), null);
	assert.equal(next(1000 + SAVES.renewEvery), "renew");
});

test("sleep alone waits for a hidden idle guest", () => {
	const { next } = fixture("sleep");
	assert.equal(next(500), null);
	assert.equal(next(9000, {}, true), null);
	assert.equal(next(10_000, { jobs: ["download"] }, true), null);
	assert.equal(next(10_500, {}, true), "sleep");
});

test("changing allowed operations takes effect on the next sample of the same guest", () => {
	const { enabled, next } = fixture();
	assert.equal(next(500), null);
	enabled.add("park");
	assert.equal(next(1000), "park");
	enabled.delete("park");
	assert.equal(next(1500), null);
});
