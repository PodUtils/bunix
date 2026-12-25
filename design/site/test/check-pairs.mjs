// SPDX-License-Identifier: 0BSD
// Check one complete first-visit run. Use the two build IDs chosen before the run.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export function checkPairs(goal, builds, records) {
	assert.ok(["scene", "text", "firefox"].includes(goal), "choose scene, text or firefox");
	const [header, ...rows] = records, summary = rows.pop();
	assert.equal(header.mode, "pairs");
	assert.equal(header.choice, goal === "firefox" ? "recommended" : "text");
	assert.deepEqual(header.builds, builds);
	assert.notEqual(builds[0], builds[1]);
	assert.equal(header.pairs, 10);
	assert.equal(header.mbit, 20);
	assert.equal(header.rttMs, 40);
	assert.equal(rows.length, 20);
	const visits = [[], []];
	let firstRecipe;
	for (const [i, row] of rows.entries()) {
		const pair = Math.floor(i / 2) + 1;
		const arm = pair % 2 ? i % 2 : 1 - i % 2;
		assert.equal(row.pair, pair);
		assert.equal(row.site, arm ? "B" : "A");
		assert.equal(row.build, builds[arm]);
		assert.equal(row.browser, rows[0].browser);
		assert.deepEqual(row.hardware, rows[0].hardware);
		assert.ok(row.hardware?.logicalProcessors > 0);
		assert.ok(Array.isArray(row.recipe), "use a setup with a recorded feature list");
		const recipe = [...row.recipe].sort();
		if (goal === "firefox") {
			for (const id of ["desktop", "browser"]) assert.ok(recipe.includes(id), "missing " + id);
			firstRecipe ??= recipe;
			assert.deepEqual(recipe, firstRecipe, "both setups must keep all selected features");
		} else assert.deepEqual(recipe, [], "use text only in both arms");
		const m = row.marks.answer;
		assert.ok([m.ms, m.bytesSinceClick, m.bytesSinceAddress].every(n => Number.isSafeInteger(n) && n > 0));
		assert.ok(m.bytesSinceAddress >= m.bytesSinceClick);
		visits[arm].push(m);
	}
	const median = visits.map(arm => Object.fromEntries(["ms", "bytesSinceClick", "bytesSinceAddress"].map(key => {
		const values = arm.map(m => m[key]).sort((a, b) => a - b);
		return [key, (values[4] + values[5]) / 2];
	})));
	assert.deepEqual(summary, { builds, pairs: 10, median });
	const [old, candidate] = median;
	if (goal === "firefox") {
		assert.ok(candidate.ms < 110000, "Firefox setup took at least 110 seconds");
		assert.ok(candidate.bytesSinceAddress < 250000000, "Firefox setup sent at least 250 MB");
	} else {
		const percent = goal === "scene" ? 100 : 110;
		assert.ok(candidate.ms * 100 <= old.ms * percent, "first-answer time exceeds the limit");
		assert.ok(candidate.bytesSinceAddress * 100 <= old.bytesSinceAddress * percent, "first-answer bytes exceed the limit");
	}
	return median;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
	const [goal, oldBuild, newBuild, log] = process.argv.slice(2);
	if (!log) throw Error("Pass scene|text|firefox OLD_BUILD NEW_BUILD LOG.");
	const records = readFileSync(log, "utf8").trim().split(/\r?\n/).map(line => JSON.parse(line));
	console.log(JSON.stringify({ goal, median: checkPairs(goal, [oldBuild, newBuild], records) }));
}
