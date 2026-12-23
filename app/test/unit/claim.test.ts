// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { CodedError } from "../../../mem/src/codes.ts";
import { Claim, KeptError } from "../../src/claim.ts";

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
	b!.release();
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
	b!.release();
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
	(await c)!.release();
	assert.deepEqual(did, ["a asked", "b asked"]);
});

test("two tabs want the machine of a tab that stands still: the second one asks the first one", async () => {
	const name = `m${n++}`, did: string[] = [];
	// It holds the lock and never hears a question.
	void navigator.locks.request(name, () => new Promise(() => {})).catch(() => did.push("a lost"));
	await wait(20);
	const b = Claim.takeOver(name, async () => void did.push("b asked"), () => did.push("b lost")), c = Claim.takeOver(name, async () => void did.push("c asked"), () => did.push("c lost"));
	await b;
	(await c)!.release();
	assert.deepEqual(did, ["a lost", "b asked"]);
});

test("a tab that cannot save the machine keeps it, also after the time for a save, until the user allows the loss", async () => {
	const name = `m${n++}`, did: string[] = [];
	const a = await Claim.take(name, async (lose) => {
		did.push(lose ? "a ends" : "a refuses");
		await wait(150);
		if (!lose) throw new CodedError("disk-full", "no space");
	}, () => did.push("a lost"));
	for (let i = 0; i < 2; i++) await assert.rejects(Claim.takeOver(name, async () => {}, () => {}), (e) => e instanceof KeptError && e.code === "disk-full");
	await wait(500);
	assert.ok(a!.held);
	assert.equal(await Claim.take(name, async () => {}, () => {}), null);
	assert.deepEqual(did, ["a refuses", "a refuses"]);
	const b = await Claim.takeOver(name, async () => {}, () => {}, true);
	assert.ok(b!.held && !a!.held);
	assert.deepEqual(did, ["a refuses", "a refuses", "a ends"]);
	b!.release();
});

test("a machine that is being deleted goes to no other tab before its files are gone", async () => {
	const name = `m${n++}`, did: string[] = [];
	// The tab stands still: it says nothing, and its lock is taken.
	const a = await Claim.take(name, () => new Promise(() => {}), () => did.push("a lost"));
	const gone = a!.alone(async () => { await wait(700); did.push("deleted"); });
	const b = await Claim.takeOver(name, async () => {}, () => {});
	did.push("b has it");
	assert.equal(await gone, true);
	assert.deepEqual(did, ["a lost", "deleted", "b has it"]);
	b!.release();
});

test("a tab that stood still before it deleted the machine deletes nothing of the next owner", async () => {
	const name = `m${n++}`;
	const a = await Claim.take(name, () => new Promise(() => {}), () => {}), b = await Claim.takeOver(name, async () => {}, () => {});
	let deleted = false;
	assert.equal(await a!.alone(async () => { deleted = true; }), false);
	assert.equal(deleted, false);
	b!.release();
	await wait(20);
	const c = await Claim.take(name, async () => {}, () => {});
	assert.equal(await c!.alone(async () => { deleted = true; }), true);
	assert.equal(deleted, true);
	c!.release();
});

test("a tab that is asked while it still waits for the files does not get the machine", async () => {
	const name = `m${n++}`;
	let done: () => void = () => {};
	const a = await Claim.take(name, () => new Promise(() => {}), () => {}), gone = a!.alone(() => new Promise<void>((r) => (done = r)));
	const b = Claim.takeOver(name, async () => {}, () => {});
	await wait(550);
	// It is no takeOver(): that one waits for its turn.
	const c = new BroadcastChannel(name);
	c.postMessage({ t: "ask", n: 1, lose: false });
	await wait(50);
	done();
	assert.equal(await gone, true);
	assert.equal(await b, null);
	c.close();
});
