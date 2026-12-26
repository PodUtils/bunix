// SPDX-License-Identifier: 0BSD
// Why Linux had no room (room.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { reportRoom, Room, roomOf } from "../../src/room.ts";

const limit = (state: "reached" | "full" | "ok" | "refused") => ({ t: "storage", what: "limit", state }) as const;

test("what the disk said explains one fault, also when it has said 'ok' meanwhile", () => {
	const r = new Room();
	assert.equal(r.take(), null, "a full drive of Linux itself");
	r.note(limit("full"));
	r.note(limit("ok"));
	r.note(limit("refused"));
	assert.equal(r.take(), "full");
	assert.equal(r.take(), null);
});

test("what still holds is said at each fault", () => {
	const r = new Room();
	r.note(limit("reached"));
	assert.equal(r.take(), "reached");
	assert.equal(r.take(), "reached");
});

test("a session has one room, from its first call on", () => {
	const s = new EventTarget(), r = roomOf(s);
	s.dispatchEvent(new CustomEvent("storage", { detail: limit("full") }));
	assert.equal(roomOf(s), r);
	assert.equal(r.take(), "full");
});

test("setup hears the disk report for its session only", () => {
	const s = new EventTarget(), room = roomOf(s), other = roomOf(new EventTarget());
	reportRoom(s, { type: "space", state: "stalled", limit: true });
	assert.equal(room.take(), "reached");
	reportRoom(s, { type: "space", state: "low" });
	reportRoom(s, { type: "space", state: "ok" });
	assert.equal(room.take(), "full");
	assert.equal(room.take(), null);
	assert.equal(other.take(), null);
});
