// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { SavePlan, SAVES, type Facts } from "../../src/saves.ts";

const stats = { sessions: 0, quietSince: 0 as number | null, fresh: false, peakUsed: 100e6, needed: 100e6 };
/** Ask each two seconds, and answer for a guest that writes to its disk `after` ms after each save. */
function hours(n: number, after: number, size = 26e6): { saves: number; bytes: number; saved: number } {
	const p = new SavePlan();
	let at = -Infinity, saves = 0, saved = 0, asked = 0;
	for (let now = 1000; now < n * 3600_000; now += 2000) {
		const good = now - at < after;
		asked++;
		if (good) saved++;
		if (p.next({ now, hiddenSince: 0, typedAt: 0, stats: { ...stats, fresh: good } }) !== "keep") continue;
		p.wrote(size);
		at = now;
		saves++;
	}
	return { saves, bytes: saves * size, saved: saved / asked };
}

test("a quiet machine is saved some seconds after the last work, and one time", () => {
	const p = new SavePlan(), at = (now: number, o: Partial<Facts> = {}, s: Partial<typeof stats> = {}) => p.next({ now, hiddenSince: 0, typedAt: 0, ...o, stats: { ...stats, quietSince: 10_000, ...s } });
	assert.equal(at(12_000), null);
	assert.equal(at(10_000 + SAVES.quietVisible, { typedAt: 12_000 }), null, "the user has typed");
	assert.equal(at(10_000 + SAVES.quietVisible, {}, { quietSince: null }), null, "the guest works");
	assert.equal(at(10_000 + SAVES.quietVisible, {}, { sessions: 1 }), null, "a program of the page runs");
	assert.equal(at(10_000 + SAVES.quietVisible), "keep");
	assert.equal(at(60_000, {}, { fresh: true }), null);
	assert.equal(at(60_000, {}, { fresh: true, peakUsed: 300e6 }), "renew", "much memory can go back");
	assert.equal(at(61_000, { hiddenSince: 59_500 }, { quietSince: 59_500 }), "keep", "a hidden page is saved sooner");
});

test("a guest that writes by itself is saved again, within the limit for the drive", () => {
	const calm = hours(1, 5 * 60_000), busy = hours(10, 3000);
	assert.ok(calm.saves <= 13 && calm.saved > 0.95, JSON.stringify(calm));
	assert.ok(busy.bytes <= SAVES.burst + 10 * SAVES.hour, JSON.stringify(busy));
	assert.ok(busy.saves > 500);
	// A write each half minute: most of the time there is a good save.
	assert.ok(hours(1, 30_000).saved > 0.45, JSON.stringify(hours(1, 30_000)));
});

test("a save that does not work is not tried again and again", () => {
	const p = new SavePlan();
	let tries = 0;
	for (let now = 1000; now < 3600_000; now += 2000) if (p.next({ now, hiddenSince: 0, typedAt: 0, stats })) {
		tries++;
		p.wrote(null);
	}
	assert.ok(tries < 100, `${tries} tries in an hour`);
});

test("hidden and quiet for long: sleep, and after a failure not at once again", () => {
	const p = new SavePlan({ sleepAfter: 60_000 }), at = (now: number) => p.next({ now, hiddenSince: 1000, typedAt: 0, stats: { ...stats, fresh: true } });
	assert.deepEqual([at(30_000), at(61_000), at(63_000), at(122_000)], [null, "sleep", null, "sleep"]);
});

test("a save that is larger than the limit still happens, only not as often", () => {
	const large = hours(3, 3000, 700e6);
	assert.ok(large.saves >= 5 && large.saves < 20, JSON.stringify(large));
});
