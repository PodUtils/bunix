// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { SaveActivity } from "../src/vm-activity.ts";
import { SavePlan, SAVES, type Facts } from "../src/plan.ts";

const stats = { sessions: 0, networkSince: null as number | null, quietSince: 0 as number | null, fresh: false, peakUsed: 100e6, needed: 100e6, jobs: [] as string[] | null | undefined };
type Stats = Partial<typeof stats>;
const asker = (p: SavePlan, quietSince = 10_000) => (now: number, o: Partial<Facts> = {}, s: Stats = {}) => p.next({ now, hiddenSince: 0, typedAt: 0, ...o, stats: { ...stats, quietSince, ...s } });

/** Ask each two seconds. Something wakes the guest `after` ms after each save, and it is quiet again at once. */
function hours(n: number, after: number, size = 26e6): { saves: number; bytes: number; saved: number; gap: number } {
	const p = new SavePlan();
	let at = -Infinity, saves = 0, saved = 0, asked = 0, gap = 0;
	for (let now = 1000; now < n * 3600_000; now += 2000) {
		const parked = now - at < after;
		asked++;
		if (parked) saved++;
		if (p.next({ now, hiddenSince: 0, typedAt: 0, stats: { ...stats, quietSince: parked ? 0 : Math.max(0, at + after), fresh: parked } }) !== "park") continue;
		p.wrote(size);
		if (saves) gap = Math.max(gap, now - at);
		at = now;
		saves++;
	}
	return { saves, bytes: saves * size, saved: saved / asked, gap };
}

test("a quiet machine stands still soon, and first after a start", () => {
	const p = new SavePlan(), at = asker(p);
	assert.equal(at(10_000 + SAVES.quietFirst - 1), null);
	assert.equal(at(10_000 + SAVES.quietFirst, {}, { peakUsed: 300e6 }), "park", "the first save comes early, and before a new worker");
	p.wrote(20e6);
	assert.equal(at(12_000), null);
	assert.equal(at(10_000 + SAVES.quietVisible), "park");
	assert.equal(at(10_000 + SAVES.quietVisible, { typedAt: 12_000 }), null, "the user has typed");
	assert.equal(at(20_000, {}, { quietSince: null }), null, "the guest works");
	assert.equal(at(20_000, {}, { sessions: 1 }), null, "a program of the page runs");
	assert.equal(at(20_000, {}, { peakUsed: 300e6 }), "renew", "much memory can go back");
	assert.equal(at(61_000, { hiddenSince: 59_500 }, { quietSince: 59_500 }), "park", "a hidden page is saved sooner");
	assert.equal(at(90_000, {}, { fresh: true, peakUsed: 300e6 }), null, "it stands still");
});

test("after a new worker the next step is to stand still, whatever the numbers say", () => {
	const p = new SavePlan(), at = asker(p), fat = { peakUsed: 300e6 };
	assert.equal(at(15_000, {}, fat), "park");
	p.wrote(30e6);
	assert.equal(at(20_000, {}, fat), "renew");
	p.wrote(30e6);
	assert.equal(at(30_000, {}, fat), "park");
	p.wrote(1e6);
	assert.equal(at(20_000 + SAVES.renewEvery - 1, {}, fat), "park");
	assert.equal(at(20_000 + SAVES.renewEvery, {}, fat), "renew");
});

test("work of the user is never stopped, and still saved", () => {
	const p = new SavePlan({ sleepAfter: 60_000 }), at = asker(p), jobs = ["make[7] running"];
	assert.equal(at(20_000, {}, { jobs }), "keep");
	p.wrote(20e6);
	assert.equal(at(60_000, {}, { jobs }), null);
	assert.equal(at(30 * 60_000, { hiddenSince: 1000 }, { jobs }), "keep", "a hidden page too, and it does not sleep");
	assert.equal(at(30 * 60_000, {}, { jobs: [] }), "park");
	assert.equal(at(30 * 60_000, {}, { jobs: undefined }), null, "the answer comes soon");
});

test("a guest that cannot name its jobs is saved, but does not stand still", () => {
	const at = asker(new SavePlan());
	assert.equal(at(20_000, {}, { jobs: null }), "keep");
	assert.equal(at(20 * 60_000, { hiddenSince: 1000 }, { jobs: null }), "keep", "it does not sleep either");
});

test("a guest that something wakes all the time is saved within the limit for the drive", () => {
	const calm = hours(1, 5 * 60_000), busy = hours(10, 3000);
	assert.ok(calm.saves <= 13 && calm.saved > 0.95, JSON.stringify(calm));
	assert.ok(busy.bytes <= SAVES.burst + 10 * SAVES.hour + 26e6 && busy.saves > 350, JSON.stringify(busy));
	// A save of the changes has some MB, so the limit does not touch it.
	assert.ok(hours(8, 30_000, 4e6).saved > 0.7, JSON.stringify(hours(8, 30_000, 4e6)));
});

test("a save larger than the limit does not switch the later ones off", () => {
	for (const size of [299e6, 301e6, 700e6, 2e9]) {
		const { saves, gap } = hours(12, 3000, size);
		assert.ok(saves > 5 && gap < 1.1 * size / SAVES.hour * 3600_000 + 10_000, `${size}: ${saves} saves, ${gap} ms`);
	}
});

test("a save that does not work is tried again, but not all the time", () => {
	const p = new SavePlan();
	let tries = 0;
	for (let now = 1000; now < 3600_000; now += 2000) if (p.next({ now, hiddenSince: 0, typedAt: 0, stats })) {
		tries++;
		p.wrote(null);
	}
	assert.ok(tries > 150 && tries <= 240, `${tries} tries in an hour`);
});

test("hidden for long: sleep, also when it stands still already, and after a failure not at once again", () => {
	for (const fresh of [false, true]) {
		const p = new SavePlan({ sleepAfter: 60_000 }), at = (now: number) => p.next({ now, hiddenSince: 1000, typedAt: 0, stats: { ...stats, fresh, quietSince: fresh ? 0 : 1000 } });
		assert.equal(at(30_000), fresh ? null : "park");
		assert.deepEqual([at(61_000), at(122_000)], ["sleep", "sleep"]);
		assert.notEqual(at(123_000), "sleep");
	}
});

test("sustained traffic gets periodic saves while the guest keeps running", () => {
	const plan = new SavePlan(), at = asker(plan);
	const stream = { quietSince: null, networkSince: 10_000, jobs: undefined };
	const first = 10_000 + SAVES.quietFirst;
	assert.equal(at(first - 1, {}, stream), null);
	assert.equal(at(first, {}, { ...stream, sessions: 1 }), null);
	assert.equal(at(first, {}, stream), "keep");
	plan.wrote(1e6);
	assert.equal(at(first + SAVES.keepEvery - 1, {}, stream), null);
	assert.equal(at(first + SAVES.keepEvery, { hiddenSince: 1 }, stream), "keep");
});

test("gaps between batches of traffic cannot postpone every later keep", () => {
	const plan = new SavePlan(), activity = new SaveActivity(), kept: number[] = [];
	for (let now = 0; now <= SAVES.keepEvery + 2000; now += 500) {
		activity.sample(now, now % 1000 === 0, false, 0, true);
		const step = plan.next({ now, hiddenSince: 0, typedAt: 0, stats: { ...stats, jobs: undefined, ...activity } });
		if (!step) continue;
		assert.equal(step, "keep");
		kept.push(now);
		plan.wrote(1000);
	}
	assert.deepEqual(kept, [500, SAVES.keepEvery + 500]);
	activity.sample(SAVES.keepEvery + 7000, false, false, 0, true);
	assert.equal(activity.networkSince, null);
});

test("unrecorded input gets a save while a job keeps the guest busy", () => {
	const p = new SavePlan(), at = asker(p);
	const active = { quietSince: null, jobs: undefined }, input = { typedAt: 10_000 };
	assert.equal(at(13_999, input, active), null);
	assert.equal(at(14_000, input, { ...active, sessions: 1 }), null);
	assert.equal(at(14_000, input, active), "keep");
	p.wrote(2e6);
	assert.equal(at(20_000, input, active), null);
	assert.equal(at(25_000, { typedAt: 21_000 }, active), "keep");
	p.wrote(null);
	assert.equal(at(26_000, { typedAt: 21_000 }, active), null);
});

test("a busy guest gets later checkpoints without another key or a quiet sample", () => {
	const plan = new SavePlan(), at = asker(plan);
	const active = { quietSince: null, jobs: undefined }, input = { typedAt: 10_000 };
	assert.equal(at(14_000, input, active), "keep");
	plan.wrote(2e6);
	const due = 14_000 + SAVES.keepEvery;
	assert.equal(at(due - 1, input, active), null);
	assert.equal(at(due, input, { ...active, sessions: 1 }), null);
	assert.equal(at(due, input, active), "keep");
	plan.wrote(null);
	assert.equal(at(due + SAVES.retry - 1, input, active), null);
	assert.equal(at(due + SAVES.retry, input, active), "keep");
	plan.wrote(2e6);
	assert.equal(at(due + SAVES.retry + 1, input, active), null);
});

test("a running checkpoint leaves the next quiet interval available for park", () => {
	const p = new SavePlan(), at = asker(p);
	assert.equal(at(20_000, {}, { quietSince: null, networkSince: 19_000 }), "keep");
	p.wrote(1e6, "keep");
	// The last frame still counts for periodic saves. No job needs the guest.
	assert.equal(at(22_000, { linkQuiet: true }, { quietSince: 21_000, networkSince: 19_000, peakUsed: 300e6 }), "park");
});

test("after a wake, short CPU bursts do not hide an idle guest indefinitely", () => {
	const p = new SavePlan(), at = asker(p);
	assert.equal(at(12_000), "park");
	p.wrote(1e6);
	const sample = { quietSince: 19_000 };
	assert.equal(at(20_000, { typedAt: 19_500 }, sample), null);
	assert.equal(at(20_000, {}, { ...sample, jobs: ["build"] }), null);
	assert.equal(at(20_000, {}, sample), "park");
});

test("save new input without a worker restart before the next park", () => {
	const p = new SavePlan(), at = asker(p);
	const fat = { peakUsed: 300e6 };
	assert.equal(at(12_000), "park");
	p.wrote(1e6);
	// The preview ended. The user typed another command.
	const input = { typedAt: 14_000 };
	assert.equal(at(18_000, input, fat), "park");
	p.wrote(1e6);
	assert.equal(at(24_000, input, { ...fat, fresh: true }), null);
	// A later wake with no new input can still release memory.
	assert.equal(at(30_000, input, fat), "renew");
});

test("a short quiet sample cannot hide a due checkpoint", () => {
	for (const jobs of [[], undefined, ["make"], null]) {
		const p = new SavePlan(), at = asker(p);
		const input = { typedAt: 10_000 };
		// Each page sample follows the start of a new quiet interval.
		const sample = (now: number) => ({ quietSince: now - 50, jobs });
		assert.equal(at(14_000, input, { ...sample(14_000), sessions: 1 }), null);
		assert.equal(at(14_000, input, sample(14_000)), "keep");
		p.wrote(1000, "keep");
		const due = 14_000 + SAVES.keepEvery;
		assert.equal(at(due - 1, input, sample(due - 1)), null);
		assert.equal(at(due, input, sample(due)), "keep");
	}
});
