// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { DamageRing, refuse, VERSION } from "../../src/protocol.ts";

test("a side with another version, or with no greeting, is refused", () => {
	assert.equal(refuse({ t: "hello", version: VERSION, can: ["screen", "a word of next year"] }), null);
	assert.match(refuse({ t: "hello", version: VERSION + 1, can: [] })!, /version 2, and this side knows 1/);
	for (const bad of [null, 7, {}, { t: "screen", display: 0 }, { t: "hello", version: "1", can: [] }, { t: "hello", version: 1 }]) assert.match(refuse(bad)!, /not a greeting/);
});

const part = (x: number) => ({ x, y: 1, width: 2, height: 3 });

test("the ring gives the parts in their order, and wakes the reader one time for each take", () => {
	const w = new DamageRing(), r = new DamageRing(w.array);
	assert.equal(w.push(part(1)), true);
	assert.equal(w.push(part(2)), false);
	assert.deepEqual(r.take(), [part(1), part(2)]);
	assert.deepEqual(r.take(), []);
	assert.equal(w.push(part(3)), true, "the reader sleeps again");
});

test("a part that comes while the reader reads wakes it again", () => {
	const w = new DamageRing();
	assert.equal(w.push(part(1)), true);
	// The reader has cleared the flag, and has not read yet.
	const r = new DamageRing(w.array), load = Atomics.load;
	let late: boolean | null = null;
	Atomics.load = ((a: Int32Array, i: number) => {
		if (late === null) {
			late = false;
			late = w.push(part(2));
		}
		return load(a, i);
	}) as typeof Atomics.load;
	try {
		r.take();
	} finally {
		Atomics.load = load;
	}
	assert.equal(late, true, "nobody would draw the second part");
});

test("a full ring asks for the whole picture, and works again after it, also when the counters run over", () => {
	const w = new DamageRing(), r = new DamageRing(w.array);
	w.array.fill(0x7ffffff0, 0, 2);
	for (let round = 0; round < 40; round++) {
		assert.equal(w.push(part(round)), true);
		assert.deepEqual(r.take(), [part(round)]);
	}
	for (let i = 0; i < 200; i++) w.push(part(i));
	assert.equal(r.take(), "all");
	assert.equal(w.push(part(7)), true);
	assert.deepEqual(r.take(), [part(7)]);
});
