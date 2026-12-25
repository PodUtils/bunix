// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import test from "node:test";
import { GuestSpace, NO_LIMIT } from "../../src/guest-space.ts";

test("raising the limit while Linux acknowledges a full drive sends the new limit", async () => {
	let room = 0;
	const first = Promise.withResolvers<void>();
	const told: number[] = [];
	const space = new GuestSpace({
		room: () => room,
		tell: async (bytes) => {
			told.push(bytes);
			if (told.length === 1) await first.promise;
			return true;
		},
	});

	const full = space.look();
	assert.deepEqual(told, [0]);
	room = Infinity;
	space.again();
	const raised = space.look();
	first.resolve();
	await Promise.all([full, raised]);
	assert.deepEqual(told, [0, NO_LIMIT]);

	await space.look();
	assert.deepEqual(told, [0, NO_LIMIT], "an idle guest receives no further message");
});

test("a resumed Linux that has its number is left alone, and the page still hears of a limit that is reached", async () => {
	let room = Infinity;
	const told: number[] = [], states: string[] = [];
	const space = new GuestSpace({ room: () => room, tell: async (bytes) => (told.push(bytes), true), onState: (s) => states.push(s) });
	space.again(NO_LIMIT);
	await space.look();
	assert.deepEqual([told, states, space.told], [[], [], NO_LIMIT]);
	room = 1000;
	space.again(1000);
	await space.look();
	assert.deepEqual([told, states], [[], ["reached"]], "a new page says it too");
	// Another number, or a save that does not say what Linux was told.
	room = 2 ** 30;
	await space.look();
	space.again();
	await space.look();
	assert.deepEqual([told, states], [[2 ** 30, 2 ** 30], ["reached", "ok"]]);
});
