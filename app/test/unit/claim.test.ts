// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { Claim } from "../../src/claim.ts";

/** The waits of claim.ts, made short: 1.5 s for an answer, 90 s for a save. */
const real = globalThis.setTimeout;
beforeEach(() => {
	globalThis.setTimeout = ((f: () => void, ms = 0) => real(f, ms === 90_000 ? 400 : ms === 1500 ? 100 : ms)) as typeof setTimeout;
});
afterEach(() => {
	globalThis.setTimeout = real;
});
const wait = (ms: number) => new Promise<void>((r) => real(r, ms));
let n = 0;

test("one tab has the machine, and another one gets it after the save", async () => {
	const name = `m${n++}`, did: string[] = [];
	const a = await Claim.take(name, async () => { did.push("a saves"); await wait(150); }, () => did.push("a lost"));
	assert.ok(a);
	assert.equal(await Claim.take(name, async () => {}, () => {}), null);
	const b = await Claim.takeOver(name, async () => {}, () => {});
	assert.deepEqual(did, ["a saves"]);
	b.release();
	await wait(20);
	const c = await Claim.take(name, async () => {}, () => {});
	assert.ok(c);
	c.release();
});

test("a tab whose save never ends loses the machine", async () => {
	const name = `m${n++}`, did: string[] = [];
	await Claim.take(name, () => new Promise(() => {}), () => did.push("a lost"));
	const t0 = Date.now(), b = await Claim.takeOver(name, async () => {}, () => {});
	assert.ok(Date.now() - t0 >= 380, "it had its time");
	await wait(20);
	assert.deepEqual(did, ["a lost"]);
	b.release();
});

test("three tabs: the one that waited longest asks the new owner, and does not take the machine from it", async () => {
	const name = `m${n++}`, did: string[] = [];
	let free: () => void = () => {};
	await Claim.take(name, () => new Promise<void>((r) => { did.push("a asked"); free = r; }), () => did.push("a lost"));
	const b = Claim.takeOver(name, async () => void did.push("b asked"), () => did.push("b lost"));
	await wait(50);
	const c = Claim.takeOver(name, async () => void did.push("c asked"), () => did.push("c lost"));
	await wait(50);
	free();
	await b;
	(await c).release();
	assert.deepEqual(did, ["a asked", "b asked"]);
});

test("two tabs want the machine of a tab that stands still: the second one asks the first one", async () => {
	const name = `m${n++}`, did: string[] = [];
	// It holds the lock and never hears a question.
	void navigator.locks.request(name, () => new Promise(() => {})).catch(() => did.push("a lost"));
	await wait(20);
	const b = Claim.takeOver(name, async () => void did.push("b asked"), () => did.push("b lost")), c = Claim.takeOver(name, async () => void did.push("c asked"), () => did.push("c lost"));
	await b;
	(await c).release();
	assert.deepEqual(did, ["a lost", "b asked"]);
});
