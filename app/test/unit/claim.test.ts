// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { CodedError } from "../../../mem/src/codes.ts";
import { alone, Claim, holds, KeptError } from "../../src/claim.ts";

/** The waits of claim.ts, made short: 1.5 s for an answer, 90 s for a save. */
const real = globalThis.setTimeout, limit = AbortSignal.timeout, short = (ms: number) => (ms >= 90_000 || ms === 15_000 ? 400 : ms === 20_000 ? 1500 : ms === 1500 ? 100 : ms);
beforeEach(() => {
	globalThis.setTimeout = ((f: () => void, ms = 0) => real(f, short(ms))) as typeof setTimeout;
	AbortSignal.timeout = (ms) => limit(short(ms));
});
afterEach(() => {
	globalThis.setTimeout = real;
	AbortSignal.timeout = limit;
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

test("a tab whose save does not end keeps the machine, until the user allows the loss", async () => {
	const name = `m${n++}`, did: string[] = [];
	const a = await Claim.take(name, () => new Promise(() => {}), () => did.push("a lost"));
	const t0 = Date.now();
	await assert.rejects(Claim.takeOver(name, async () => {}, () => {}), (e) => e instanceof KeptError && e.code === null);
	assert.ok(Date.now() - t0 >= 380, "it had its time");
	assert.ok(a!.held);
	const b = await Claim.takeOver(name, async () => {}, () => {}, true);
	await wait(20);
	assert.deepEqual([did, a!.held, b!.held], [["a lost"], false, true]);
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
	await assert.rejects(Claim.takeOver(name, async () => {}, () => {}), KeptError);
	const b = Claim.takeOver(name, async () => void did.push("b asked"), () => did.push("b lost"), true), c = Claim.takeOver(name, async () => void did.push("c asked"), () => did.push("c lost"));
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

test("a tab of the first test version ends its machine for each question that it knows, so it gets one only when the user allows the loss", async () => {
	const name = `m${n++}`, c = new BroadcastChannel(name), heard: string[] = [];
	// Its page: it answers to "ask", and lets the lock go also when the save does not work.
	void navigator.locks.request(name, () => new Promise<void>((free) => {
		c.onmessage = ({ data }) => {
			if (data.t !== "ask") return;
			c.postMessage({ t: "wait" });
			heard.push("ended");
			free();
		};
	}));
	await wait(10);
	await assert.rejects(Claim.takeOver(name, async () => {}, () => {}), KeptError);
	assert.deepEqual(heard, []);
	const b = await Claim.takeOver(name, async () => {}, () => {}, true);
	assert.deepEqual([heard, b!.held], [["ended"], true]);
	b!.release();
	c.close();
});

test("a machine that is being deleted goes to no other tab before its files are gone", async () => {
	const name = `m${n++}`, did: string[] = [];
	// The tab stands still: it says nothing, and its lock is taken.
	const a = await Claim.take(name, () => new Promise(() => {}), () => did.push("a lost"));
	const gone = a!.alone(async () => { await wait(700); did.push("deleted"); });
	const b = await Claim.takeOver(name, async () => {}, () => {}, true);
	did.push("b has it");
	assert.equal(await gone, true);
	assert.deepEqual(did, ["a lost", "deleted", "b has it"]);
	b!.release();
});

test("a tab that stood still before it deleted the machine deletes nothing of the next owner", async () => {
	const name = `m${n++}`;
	const a = await Claim.take(name, () => new Promise(() => {}), () => {}), b = await Claim.takeOver(name, async () => {}, () => {}, true);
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
	const b = Claim.takeOver(name, async () => {}, () => {}, true);
	await wait(550);
	// It is no takeOver(): that one waits for its turn.
	const c = new BroadcastChannel(name);
	c.postMessage({ t: "want", n: 1 });
	await wait(50);
	done();
	assert.equal(await gone, true);
	assert.equal(await b, null);
	c.close();
});

test("a deletion that failed leaves the files with the tab that has the machine", async () => {
	const name = `m${n++}`, a = await Claim.take(name, async () => {}, () => {});
	await assert.rejects(a!.alone(async () => { throw new Error("cannot delete"); }), /cannot delete/);
	assert.deepEqual([a!.held, await alone(name, async () => {})], [true, false]);
	a!.release();
});

test("a tab that stands still in the middle of its question does not block the others for ever", async () => {
	const name = `m${n++}`, a = await Claim.take(name, async () => {}, () => {});
	void navigator.locks.request(`turn ${name}`, () => new Promise(() => {})).catch(() => {});
	await wait(10);
	await assert.rejects(Claim.takeOver(name, async () => {}, () => {}), (e) => e instanceof KeptError && e.code === null);
	assert.ok(a!.held);
	const b = await Claim.takeOver(name, async () => {}, () => {}, true);
	assert.ok(b!.held && !a!.held);
	b!.release();
});

test("a tab that deletes the files and stands still: the next one says so, and lets the machine go", async () => {
	const name = `m${n++}`;
	void navigator.locks.request(`files ${name}`, () => new Promise(() => {}));
	await wait(10);
	await assert.rejects(Claim.take(name, async () => {}, () => {}), { code: "disk-in-use" });
	await wait(20);
	assert.equal(await navigator.locks.request(name, { ifAvailable: true }, async (l) => !!l), true);
});

test("a tab that stood still while another one took the lock finds that out before it deletes", async (t) => {
	const name = `m${n++}`, query = navigator.locks.query.bind(navigator.locks);
	assert.equal(await holds(name), false);
	const a = await Claim.take(name, async () => {}, () => {});
	assert.equal(await holds(name), true);
	// The lock is with another tab, and the message about that did not arrive yet.
	t.mock.method(navigator.locks, "query", async () => {
		const q = await query();
		return { ...q, held: q.held!.map((l) => (l.name === name ? { ...l, clientId: "another tab" } : l)) };
	});
	assert.deepEqual([await holds(name), a!.held], [false, true]);
	let deleted = false;
	assert.equal(await a!.alone(async () => { deleted = true; }), false);
	assert.equal(deleted, false);
	a!.release();
});

test("a yes of the user is for the tab of that moment: a tab that stood still in its turn takes nothing from the next owner", async (t) => {
	const name = `m${n++}`, query = navigator.locks.query.bind(navigator.locks);
	const a = await Claim.take(name, () => new Promise(() => {}), () => {});
	// When its time for the force comes, the turn is with another tab.
	t.mock.method(navigator.locks, "query", async () => {
		const q = await query();
		return { ...q, held: q.held!.map((l) => (l.name === `turn ${name}` ? { ...l, clientId: "another tab" } : l)) };
	});
	await assert.rejects(Claim.takeOver(name, async () => {}, () => {}, true), KeptError);
	assert.ok(a!.held);
	a!.release();
});

test("the user who allows the loss does not wait for a save that never ends", async () => {
	const name = `m${n++}`, a = await Claim.take(name, (lose) => (lose ? Promise.resolve() : new Promise(() => {})), () => {});
	const first = assert.rejects(Claim.takeOver(name, async () => {}, () => {}), KeptError);
	await first;
	const t0 = Date.now(), b = await Claim.takeOver(name, async () => {}, () => {}, true);
	assert.ok(Date.now() - t0 < 100 && b!.held && !a!.held);
	b!.release();
});
