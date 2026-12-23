// SPDX-License-Identifier: 0BSD
// The keys of the user on their way: a paste that waits for its text, and a
// machine that is away for a moment.
import assert from "node:assert/strict";
import { test } from "node:test";
import { InputLine } from "../../src/line.ts";
import type { ToGuest } from "../../src/protocol.ts";

const V = 47, CTRL = 29, SHIFT = 42, A = 30;
const key = (code: number, down: boolean): ToGuest => ({ t: "key", code, down });
function line() {
	const got: string[] = [], l = new InputLine((m) => got.push(m.t === "key" ? `${m.down ? "+" : "-"}${m.code}` : m.t));
	return { got, l, press: (c: number) => (l.send(key(c, true)), l.send(key(c, false))) };
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("a paste waits for its text, and all that comes after it waits too", () => {
	const { got, l, press } = line();
	l.send(key(CTRL, true));
	l.paste(V, () => assert.fail("the paste event came"));
	press(V);
	const done = l.pasteEvent();
	l.send(key(CTRL, false));
	press(A);
	assert.deepEqual(got, ["+29"]);
	done(true);
	assert.deepEqual(got, ["+29", "+47", "-47", "-29", "+30", "-30"]);
});

test("a text that did not arrive is not pasted, and no other key is lost", () => {
	const { got, l, press } = line();
	l.send(key(CTRL, true));
	l.paste(V, () => true);
	l.send(key(V, true));
	const done = l.pasteEvent();
	l.send({ t: "release" });
	assert.deepEqual(got, ["+29"], "the page lost the focus, and the old text must not go in");
	done(false);
	l.send(key(V, false));
	press(A);
	assert.deepEqual(got, ["+29", "release", "-47", "+30", "-30"]);
});

test("two pastes wait each for its own text", () => {
	const { got, l, press } = line();
	l.paste(V, () => true);
	press(V);
	const one = l.pasteEvent();
	l.paste(V, () => true);
	press(V);
	const two = l.pasteEvent();
	two(true);
	assert.deepEqual(got, []);
	one(false);
	assert.deepEqual(got, ["-47", "+47", "-47"], "the second one only");
});

test("without a paste event the owner decides", async () => {
	for (const go of [true, false]) {
		const { got, l, press } = line();
		l.paste(V, () => go);
		press(V);
		await wait(450);
		assert.deepEqual(got, go ? ["+47", "-47"] : ["-47"]);
	}
});

test("what the user types while the machine is away comes after it, with the held keys", () => {
	const { got, l, press } = line();
	l.send(key(SHIFT, true));
	press(A);
	l.pause();
	press(A);
	l.clear();
	l.send(key(SHIFT, false));
	press(A);
	assert.deepEqual(got, ["+42", "+30", "-30"]);
	l.resume();
	assert.deepEqual(got.slice(3), ["+42", "+30", "-30", "-42", "+30", "-30"]);
});

test("a new connection of a machine that was not away gets no old keys", async () => {
	const { got, l, press } = line();
	l.paste(V, () => true);
	press(V);
	l.clear();
	await wait(450);
	press(A);
	assert.deepEqual(got, ["+30", "-30"]);
});
