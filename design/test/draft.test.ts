// SPDX-License-Identifier: 0BSD
// The cloths: a loom could make them, each machine has its own, and the name is in the hem.

import assert from "node:assert/strict";
import { test } from "node:test";
import { clothOf, ENDS, FEATURES, iconOf, over, type Cloth } from "../src/draft.ts";

const systems = ["debian", "ubuntu", "arch", "alpine"], all = Object.keys(FEATURES);
const cloths = systems.flatMap((system) => [[], ["browser", "office"], all].map((features) => clothOf({ system, features, name: "Writing desk" })));

/** The longest way of a thread over others, in the body of each part. */
function float(c: Cloth): number {
	let most = 0;
	for (const { from, picks, id } of c.parts) if (id !== "settings") {
		for (let e = 0; e < c.ends; e++) for (let p = from, n = 0, was: boolean | null = null; p < from + picks; p++) { const up = over(c.rows[p]!.weave, e, p); n = up === was ? n + 1 : 1; was = up; most = Math.max(most, n); }
		for (let p = from; p < from + picks; p++) for (let e = 0, n = 0, was: boolean | null = null; e < c.ends; e++) { const up = over(c.rows[p]!.weave, e, p); n = up === was ? n + 1 : 1; was = up; most = Math.max(most, n); }
	}
	return most;
}

test("no thread lies loose over more than seven others", () => {
	for (const c of cloths) assert.ok(float(c) <= 7, `${c.system}: ${float(c)}`);
});

test("a cloth is as wide as the loom at most, and each part can be seen", () => {
	for (const c of cloths) {
		assert.ok(c.ends <= ENDS && c.warp.length === c.ends && c.rows.length === c.picks);
		assert.ok(c.picks >= 90 && c.picks <= 180, `${c.system}: ${c.picks} rows`);
		assert.deepEqual(c.parts.map((p) => p.picks > 0), [true, true, true, c.rows.some((r) => r.feature), true]);
	}
});

test("the same machine has the same cloth, and another one has not", () => {
	const look = (c: Cloth) => JSON.stringify([c.warp, c.rows]), a = { system: "debian", features: ["browser"], name: "a" };
	assert.equal(look(clothOf(a)), look(clothOf({ ...a })));
	for (const other of [{ ...a, name: "b" }, { ...a, features: ["office"] }, { ...a, system: "ubuntu" }, { ...a, desktop: false }]) assert.notEqual(look(clothOf(a)), look(clothOf(other)));
});

test("the hem has the name in ones and zeros", () => {
	for (const name of ["marta", "Büro", "日本"]) {
		const c = clothOf({ name }), rows = c.rows.map((r, p) => ({ r, p })).filter(({ r }) => r.weave.startsWith(":")).slice(0, 8), bytes = new TextEncoder().encode(name);
		// The end 1 of a tile is on top in three rows of four where the bit is 1, and in one of four where it is 0.
		const read = [...bytes].map((_, i) => rows.reduce((n, { r }) => n * 2 + Number(r.weave[1 + i]), 0));
		assert.deepEqual(read, [...bytes]);
	}
});

test("a name that is empty, long or strange, and a system or a feature that nobody knows", () => {
	for (const x of [{ name: "" }, { name: "x".repeat(400) }, { name: "\u0000😀" }, { system: "freebsd" }, { features: ["new-thing", "new-thing", "constructor"] }]) {
		const c = clothOf(x);
		assert.equal(iconOf(c).length, 64);
		for (let p = 0; p < c.picks; p++) for (let e = 0; e < c.ends; e++) over(c.rows[p]!.weave, e, p);
	}
});
