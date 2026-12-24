// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { killAfter } from "./kill-deadline.ts";

test("the host kills at the deadline while a browser observation is pending", async t => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const reply = Promise.withResolvers<string>(), seen: string[] = [];
	let kills = 0;
	const end = killAfter(8000, () => reply.promise, s => seen.push(s), () => { kills++; });
	t.mock.timers.tick(7999);
	assert.equal(kills, 0);
	t.mock.timers.tick(1);
	await end;
	assert.equal(kills, 1);
	reply.resolve("late");
	await Promise.resolve();
	assert.deepEqual(seen, []);
});

test("an observation failure before the kill fails the visit", async t => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	let killed = false;
	const error = new Error("browser closed");
	await assert.rejects(killAfter(8000, async () => { throw error; }, () => {}, () => { killed = true; }), e => e === error);
	t.mock.timers.tick(8000);
	assert.equal(killed, false);
});
