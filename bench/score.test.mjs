// SPDX-License-Identifier: 0BSD
// The tests of the scoreboard. selftest.mjs runs them.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { add, verdict } from "./score.mjs";

export async function scoreTests(test, out) {
	await test("the scoreboard names what got worse, for each system apart, and a lost file always", () => {
		const file = join(out, "SCORE.md");
		const score = (build, more = {}, system = "Edge, Windows") => ({ date: "2026-01-01 00:00", build, system, rounds: 3, values: { first: 18, firstMb: 40, later: 6, wentOn: "3/6", restMib: 400, keyMs: 20, loop: 8, python: 1, write: 0.1, kept: "6/6", failed: 0, ...more } });
		assert.deepEqual(add(score("a"), file), []);
		assert.deepEqual(add(score("b", { first: 19.7, later: 3 }), file), []);
		assert.deepEqual(add(score("c", { first: 25 }, "Chromium, Linux"), file), []);
		assert.deepEqual(add(score("d", { first: 21.8, wentOn: "2/6" }), file).map((w) => w.split(":")[0]), ["first visit", "later visit", "later visits that went on"]);
		assert.deepEqual(add(score("e", { first: 21, kept: "5/6", failed: 1 }), file), ["files kept: 5/6", "failed units: 1"]);
		assert.equal(readFileSync(file, "utf8").split("\n").filter((l) => /^\| 2026/.test(l)).length, 5);
	});
	await test("a line compares with the other version of its own run, if there was one", () => {
		const file = join(out, "SCORE-against.md"), values = { first: 18, firstMb: 40, later: 1, again: 4, wentOn: "3/3", restMib: 300, keyMs: 30, loop: 3, python: 0.7, write: 0.07, kept: "6/6", failed: 0 };
		const score = (build, more, against) => ({ date: "2026-01-01 00:00", build, system: "Edge, Windows", rounds: 3, values: { ...values, ...more }, raw: [], ...(against ? { against } : {}) });
		add(score("a", {}), file);
		assert.deepEqual(add(score("b", { loop: 5 }), file).map((w) => w.split(":")[0]), ["shell loop, s"]);
		assert.deepEqual(add(score("c", { loop: 5 }, { build: "a", system: "Edge, Windows", values: { ...values, loop: 4.9 } }), file), []);
	});
	await test("an accepted number has a limit and counts only against the build that it names", () => {
		const slow = "first visit: click to answer, s: 18.8 to 82.3", lost = "files kept: 5/6", may = { against: "old", numbers: { first: { atMost: 90, why: "setup" }, kept: { atMost: 9, why: "no" } } };
		assert.deepEqual(verdict([slow, lost], "old", may).stop, [lost]);
		assert.equal(verdict([slow], "old", may).known.length, 1);
		assert.deepEqual(verdict([slow], "other", may).stop, [slow]);
		assert.deepEqual(verdict(["first visit: click to answer, s: 18.8 to 91"], "old", may).stop.length, 1);
		assert.deepEqual(verdict([slow], undefined, may), { stop: [], known: [] });
	});
}
