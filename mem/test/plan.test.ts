// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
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
	assert.equal(at(12_000, { typedAt: 11_000 }), null, "the user can type on");
	assert.equal(at(11_000 + SAVES.quietVisible, { typedAt: 11_000 }), "park");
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

test("a save after which the guest goes on ends no hurry: it stands still at the next quiet moment", () => {
	const plan = new SavePlan(), at = asker(plan), fat = { peakUsed: 300e6 };
	// The network of a guest that has just started moves for a moment.
	assert.equal(at(10_500, {}, { quietSince: null, networkSince: 10_000, jobs: undefined }), "keep");
	plan.wrote(26e6, "keep");
	assert.equal(at(12_000 + SAVES.quietFirst, {}, { ...fat, quietSince: 12_000 }), "park", "not after a longer wait, and before a new worker");
	plan.wrote(5e6, "park");
	assert.equal(at(20_000 + SAVES.quietFirst, { typedAt: 19_000 }, { quietSince: 20_000 }), null, "from now on it waits longer when somebody has typed");
	plan.started();
	assert.equal(at(30_000 + SAVES.quietFirst, {}, { quietSince: 30_000 }), "park", "after a new start the first save is due again");
});

test("a guest that works all the time after its boot gets its first save all the same", () => {
	const busy = { quietSince: null, jobs: undefined };
	for (const [step, readyAt, o, s] of [
		["keep", 10_000, {}, {}], [null, 0, {}, {}], [null, 11_000, {}, {}], [null, 10_000, { typedAt: 14_000 }, {}], [null, 10_000, { typedAt: 14_900 }, {}], [null, 10_000, {}, { sessions: 1 }],
	] as const) assert.equal(asker(new SavePlan())(10_000 + SAVES.firstBusy, { readyAt, ...o }, { ...busy, ...s }), step, JSON.stringify([readyAt, o, s]));
	const plan = new SavePlan(), at = asker(plan);
	assert.equal(at(15_000, { readyAt: 10_000 }, busy), "keep");
	plan.wrote(null);
	assert.equal(at(16_000, { readyAt: 10_000 }, busy), null, "not at once again");
	assert.equal(at(15_000 + SAVES.retry, { readyAt: 10_000 }, busy), "keep");
	plan.wrote(26e6, "keep");
	assert.equal(at(60_000, { readyAt: 10_000 }, busy), null, "only the first");
});

test("the first save does not stop a short command of the user, and a long one only once", () => {
	const busy = { quietSince: null, jobs: undefined }, readyAt = 10_000, ask = (p: SavePlan, now: number, typedAt: number) => asker(p)(now, { readyAt, typedAt }, busy);
	const p = new SavePlan();
	for (let now = 11_000; now < 12_000 + SAVES.firstJob; now += 500) assert.equal(ask(p, now, 12_000), null, `${now}`);
	assert.equal(ask(p, 12_000 + SAVES.firstJob, 12_000), "keep");
	// One command after the other, with no quiet moment between them: at last it comes all the same.
	const q = new SavePlan();
	let at = 0;
	for (let now = 11_000; !at && now < 200_000; now += 500) if (ask(q, now, now - now % 5000)) at = now;
	assert.ok(at >= readyAt + SAVES.firstLate && at <= readyAt + SAVES.firstLate + 1000, `${at}`);
});

test("something wakes a saved guest, and nobody types: it stands still again at the first quiet moment", () => {
	const p = new SavePlan(), at = asker(p);
	assert.equal(at(12_000, { typedAt: 11_000 }), "park");
	p.wrote(20e6);
	assert.equal(at(30_000 + SAVES.quietFirst - 1, { typedAt: 11_000 }, { quietSince: 30_000 }), null);
	assert.equal(at(30_000 + SAVES.quietFirst, { typedAt: 11_000 }, { quietSince: 30_000 }), "park");
	p.wrote(3e6);
	assert.equal(at(40_000 + SAVES.quietFirst, { typedAt: 39_000 }, { quietSince: 40_000 }), null, "with input it waits as before");
	assert.equal(at(40_000 + SAVES.quietVisible, { typedAt: 39_000 }, { quietSince: 40_000 }), "park");
	// A new worker takes the memory over and runs on: its save is old with the next write, so the next one comes soon.
	assert.equal(at(50_000, {}, { quietSince: 40_000, peakUsed: 300e6 }), "renew");
	p.wrote(3e6, "renew");
	assert.equal(at(52_000 + SAVES.quietFirst, {}, { quietSince: 52_000, peakUsed: 300e6 }), "park");
});
