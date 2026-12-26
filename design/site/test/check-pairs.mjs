// SPDX-License-Identifier: 0BSD
// Check one complete first-visit run. Use the two build IDs chosen before the run.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export function answerMedians(visits) {
	return visits.map(arm => Object.fromEntries(["ms", "bytesSinceClick", "bytesSinceAddress"].map(key => {
		const values = arm.map(m => m[key]).sort((a, b) => a - b);
		return [key, (values[4] + values[5]) / 2];
	})));
}

// A batch belongs to one named run on one physical PC.
export function pairBatch(spec) {
	const match = /^([a-z0-9][a-z0-9-]{0,63})\/([1-9]|10)-([1-9]|10)$/.exec(spec);
	assert.ok(match && Number(match[2]) <= Number(match[3]), "use RUN/FIRST-LAST with pair numbers from 1 to 10");
	return { run: match[1], first: Number(match[2]), last: Number(match[3]) };
}

export function joinBatches(logs) {
	const [{ batch: firstBatch, ...header }] = logs[0];
	assert.ok(firstBatch, "expected a batch header");
	assert.ok(typeof firstBatch.run === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(firstBatch.run), "missing or invalid run name");
	const rows = [];
	let next = 1;
	for (const [head, ...entries] of logs) {
		const { batch, ...settings } = head;
		assert.deepEqual(settings, header, "the builds and run settings must match");
		assert.equal(batch.run, firstBatch.run, "use batches from one run");
		assert.equal(batch.first, next, "missing, repeated or out-of-order batch");
		assert.ok(Number.isInteger(batch.last) && batch.last >= next && batch.last <= 10);
		assert.equal(entries.length, 2 * (batch.last - next + 1), "incomplete batch");
		rows.push(...entries);
		next = batch.last + 1;
	}
	assert.equal(next, 11, "the run needs all ten pairs");
	const visits = ["A", "B"].map(site => rows.filter(row => row.site === site).map(row => row.marks.answer));
	return [header, ...rows, { builds: header.builds, pairs: 10, median: answerMedians(visits) }];
}

export function checkPairs(goal, builds, records) {
	assert.ok(["scene", "text", "firefox"].includes(goal), "choose scene, text or firefox");
	const [header, ...rows] = records, summary = rows.pop();
	assert.equal(header.mode, "pairs");
	if (header.goal) assert.equal(header.goal, goal);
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
	const median = answerMedians(visits);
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
	const [goal, oldBuild, newBuild, ...files] = process.argv.slice(2);
	if (!files.length) throw Error("Pass scene|text|firefox OLD_BUILD NEW_BUILD LOG [LOG...].");
	const logs = files.map(file => readFileSync(file, "utf8").trim().split(/\r?\n/).map(line => JSON.parse(line)));
	const batched = logs.length > 1 || logs[0][0].batch;
	const records = batched ? joinBatches(logs) : logs[0];
	if (batched) console.log(JSON.stringify(records.at(-1)));
	console.log(JSON.stringify({ goal, median: checkPairs(goal, [oldBuild, newBuild], records) }));
}
