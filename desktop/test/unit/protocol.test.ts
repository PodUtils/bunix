// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { DamageRing, refuse, VERSION } from "../../src/protocol.ts";

test("a side with another version, or with no greeting, is refused", () => {
	assert.equal(refuse({ t: "hello", version: VERSION, can: ["screen", "a word of next year"] }), null);
	assert.match(refuse({ t: "hello", version: VERSION + 1, can: [] })!, /version 2, and this side knows 1/);
	for (const bad of [null, 7, {}, { t: "screen", display: 0 }, { t: "hello", version: "1", can: [] }, { t: "hello", version: 1 }]) assert.match(refuse(bad)!, /not a greeting/);
});

test("the ring gives the parts in their order, and says once that it is not empty", () => {
	const w = new DamageRing(), r = new DamageRing(w.array), part = (x: number) => ({ x, y: 1, width: 2, height: 3 });
	assert.equal(w.push(part(1)), true);
	assert.equal(w.push(part(2)), false);
	assert.deepEqual(r.take(), [part(1), part(2)]);
	assert.equal(r.empty, true);
	assert.equal(w.push(part(3)), true, "the reader sleeps again");
});

test("a full ring asks for the whole picture, and works again after it", () => {
	const w = new DamageRing(), r = new DamageRing(w.array);
	for (let i = 0; i < 200; i++) w.push({ x: i, y: 0, width: 1, height: 1 });
	assert.equal(r.take(), "all");
	assert.equal(r.empty, true);
	for (let round = 0; round < 50; round++) {
		assert.equal(w.push({ x: round, y: 0, width: 1, height: 1 }), true);
		assert.deepEqual(r.take(), [{ x: round, y: 0, width: 1, height: 1 }]);
	}
});
