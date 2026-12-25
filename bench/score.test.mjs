// SPDX-License-Identifier: 0BSD
// The tests of the scoreboard. selftest.mjs runs them.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { add, best, verdict } from "./score.mjs";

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
	await test("small losses add up: a version is compared with the best one too, whatever machine measured it", () => {
		const file = join(out, "SCORE-best.md"), values = { first: 20, firstMb: 40, later: 1, again: 4, wentOn: "3/3", restMib: 300, keyMs: 30, loop: 3, python: 0.7, write: 0.07, kept: "6/6", failed: 0 }, [a, b, c, d] = ["a", "b", "c", "d"].map((x) => x.repeat(12));
		// The second machine is half as fast: only the change on one machine counts.
		const score = (build, later, against, before, system = "Edge, Windows") => ({ date: "2026-01-01 00:00", build, system, rounds: 3, values: { ...values, later }, ...(against && { against: { build: against, values: { ...values, later: before } } }) });
		const read = () => readFileSync(file, "utf8");
		add(score(a, 1), file);
		add(score(b, 2.16, a, 2, "Edge, Windows, GitHub windows-2025"), file);
		assert.deepEqual(best(score(c, 1.01, b, 1), read()), []);
		assert.deepEqual(best(score(c, 1.08, b, 1), read()), [`later visit: page to answer, s (later): 17% behind ${a}`]);
		// The line of the version itself can be there already.
		add(score(c, 1.08, b, 1), file);
		assert.equal(best(score(c, 1.08, b, 1), read()).length, 1);
		const reason = `${read()}\n* ${b} later: the page waits for the login now\n`;
		assert.deepEqual(best(score(c, 1.08, b, 1), reason), []);
		assert.deepEqual(best(score(d, 1.05, c, 1), reason), [`later visit: page to answer, s (later): 13% behind ${b}`]);
		// An allowance has a limit, is for one build, and does not become the new normal.
		const may = `${read()}\n* ${c} later up to 20%: it keeps the programs\n`;
		assert.deepEqual(best(score(c, 1.08, b, 1), may), []);
		assert.equal(best(score(c, 1.13, b, 1), may).length, 1);
		assert.deepEqual(best(score(d, 1, c, 1), may), [`later visit: page to answer, s (later): 17% behind ${a}`]);
		writeFileSync(file, reason);
		add(score(d, 1, c, 1), file);
		assert.ok(read().indexOf(`| ${d} |`) < read().indexOf(`* ${b} later`), "a new line stands in the table and not below the reasons");
		assert.throws(() => best(score(d, 1, "e".repeat(12), 1), read()), /no line for eeeeeeeeeeee/);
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
