// SPDX-License-Identifier: 0BSD
// The keys of the user on their way: a paste that waits for its text, and a
// machine that is away for a moment.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { InputLine, type Input } from "../../src/line.ts";

const V = 47, CTRL = 29, SHIFT = 42, A = 30;
const key = (code: number, down: boolean): Input => ({ t: "key", code, down });
/** A line that ends with its test. One that waits for an answer asks again and again, and node would never end. */
const open: InputLine[] = [];
class Line extends InputLine {
	constructor(...a: ConstructorParameters<typeof InputLine>) {
		super(...a);
		open.push(this);
	}
}
afterEach(() => open.splice(0).forEach((l) => l.clear(false)));
function line() {
	const got: string[] = [], l = new Line((m) => got.push(m.t === "key" ? `${m.down ? "+" : "-"}${m.code}` : m.t));
	return { got, l, press: (c: number) => (l.send(key(c, true)), l.send(key(c, false))) };
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The keys for a paste, as the view gives them: the line takes the press itself. */
function pasteKeys(l: InputLine, none: () => boolean = () => true): void {
	l.paste(V, none);
	l.send(key(V, false));
}

test("a paste waits for its text, and all that comes after it waits too", () => {
	const { got, l, press } = line();
	l.send(key(CTRL, true));
	pasteKeys(l, () => assert.fail("the paste event came"));
	const done = l.pasteEvent()!;
	l.send(key(CTRL, false));
	press(A);
	assert.deepEqual(got, ["+29"]);
	done(true);
	assert.deepEqual(got, ["+29", "+47", "-47", "-29", "+30", "-30"]);
	assert.equal(l.pasteEvent(), null);
});

test("a text that did not arrive is not pasted, and no other key is lost", () => {
	const { got, l, press } = line();
	l.send(key(CTRL, true));
	l.paste(V, () => true);
	const done = l.pasteEvent()!;
	l.send({ t: "release" });
	assert.deepEqual(got, ["+29"], "the page lost the focus, and the old text must not go in");
	done(false);
	press(A);
	assert.deepEqual(got, ["+29", "release", "+30", "-30"]);
});

test("two pastes wait each for its own text", () => {
	const { got, l } = line();
	pasteKeys(l);
	const one = l.pasteEvent()!;
	pasteKeys(l);
	const two = l.pasteEvent()!;
	two(true);
	assert.deepEqual(got, []);
	one(false);
	assert.deepEqual(got, ["-47", "+47", "-47"], "the second one only");
});

test("without a paste event the owner decides", async () => {
	for (const go of [true, false]) {
		const { got, l } = line();
		pasteKeys(l, () => go);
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

test("a held key goes down again only if the guest had it down", () => {
	// Ctrl went up behind a paste that waited, so the guest still has it down.
	const a = line();
	a.l.send(key(CTRL, true));
	pasteKeys(a.l);
	a.l.pasteEvent()!(true);
	assert.deepEqual(a.got, ["+29", "+47", "-47"]);
	pasteKeys(a.l);
	const done = a.l.pasteEvent()!;
	a.l.send(key(CTRL, false));
	a.l.pause();
	done(true);
	a.got.length = 0;
	a.l.clear();
	a.l.resume();
	assert.deepEqual(a.got, ["+29", "+47", "-47", "-29"]);
	// Shift went down behind a paste that waited: the guest does not have it.
	const b = line();
	pasteKeys(b.l);
	const go = b.l.pasteEvent()!;
	b.press(A);
	b.l.send(key(SHIFT, true));
	b.l.pause();
	go(false);
	b.l.clear();
	b.l.resume();
	assert.deepEqual(b.got, ["-47", "+30", "-30", "+42"]);
});

test("a paste that was refused while the machine is away does not come later", () => {
	const { got, l, press } = line();
	l.send(key(CTRL, true));
	l.pause();
	pasteKeys(l);
	l.pasteEvent()!(false);
	pasteKeys(l);
	l.pasteEvent();
	l.clear();
	l.resume();
	press(A);
	assert.ok(!got.includes("+47"), got.join(" "));
	assert.deepEqual(got.slice(-2), ["+30", "-30"]);
});

test("a new connection of a machine that was not away gets no old keys", async () => {
	const { got, l, press } = line();
	pasteKeys(l);
	l.clear();
	await wait(450);
	press(A);
	assert.deepEqual(got, ["+30", "-30"]);
});

test("the pointer keeps its order, and only the end of a way waits", () => {
	const got: Input[] = [], l = new Line((m) => got.push(m)), at = (x: number): Input => ({ t: "move", display: 0, x, y: 0, pixel: { x: 0, y: 0 } });
	pasteKeys(l);
	const done = l.pasteEvent()!;
	l.send(at(0.1));
	l.send(at(0.2));
	l.send({ t: "button", code: 272, down: true });
	for (let i = 0; i < 5000; i++) l.send(at(i / 5000));
	l.send(at(0.9));
	done(false);
	assert.deepEqual(got.slice(1), [at(0.2), { t: "button", code: 272, down: true }, at(0.9)]);
});

test("when too much waits, nothing stays down in the guest, and the user hears it", () => {
	const down = new Set<number>();
	let lost = 0;
	const l = new Line((m) => {
		if (m.t === "release") down.clear();
		if (m.t === "key") down[m.down ? "add" : "delete"](m.code);
	}, () => lost++);
	l.pause();
	for (let i = 0; i < 1003; i++) l.send(key(A, i % 2 === 0));
	l.send(key(A, false));
	l.resume();
	assert.equal(lost, 1);
	assert.equal(down.size, 0);
});

/** A line to an X server that says when it has taken something: give() lets it. */
function slow() {
	const got: string[] = [], signs: (() => void)[] = [];
	const l = new Line((m) => got.push(m.t === "key" ? `${m.down ? "+" : "-"}${m.code}` : m.t === "button" ? `${m.down ? "down" : "up"}` : m.t), () => {}, () => new Promise<void>((r) => signs.push(r)));
	const click = () => (l.send({ t: "button", code: 272, down: true }), l.send({ t: "button", code: 272, down: false }));
	const give = async () => {
		signs.splice(0).forEach((r) => r());
		await wait(0);
	};
	return { got, l, signs, click, give, press: (c: number) => (l.send(key(c, true)), l.send(key(c, false))) };
}

test("a letter after a click waits until X has the click, and a click after a letter too", async () => {
	const { got, press, click, give, signs } = slow();
	click();
	press(A);
	click();
	assert.deepEqual(got, ["down"]);
	await give();
	assert.deepEqual(got, ["down", "up"]);
	await give();
	assert.deepEqual(got, ["down", "up", "+30", "-30"]);
	await give();
	assert.deepEqual(got.slice(4), ["down"]);
	await give();
	assert.deepEqual(got.slice(4), ["down", "up"]);
	await give();
	assert.equal(signs.length, 0);
	press(A);
	press(A);
	assert.equal(got.length, 10, "typing alone does not wait");
});

test("a paste installs its text after earlier keys, then sends the shortcut after the guest takes the text", async () => {
	const { l, got, press, give } = slow(), installed = Promise.withResolvers<boolean>();
	let writes = 0;
	l.send(key(CTRL, true));
	press(46);
	pasteKeys(l);
	l.pasteEvent()!(() => {
		writes++;
		return installed.promise;
	});
	l.send(key(CTRL, false));
	assert.equal(writes, 0, "the earlier copy is still in the input queue");
	assert.deepEqual(got, ["+29", "+46", "-46"]);
	await give();
	assert.equal(writes, 1, "install the text after the guest takes the copy keys");
	assert.deepEqual(got, ["+29", "+46", "-46"], "the paste waits for the clipboard answer");
	installed.resolve(true);
	await wait(0);
	assert.deepEqual(got, ["+29", "+46", "-46", "+47", "-47", "-29"]);
});

test("a queue of the guest never gets more than it holds", async () => {
	const { got, press, give } = slow();
	for (let i = 0; i < 40; i++) press(A);
	let last = 0;
	while (got.length < 80) {
		assert.ok(got.length > last && got.length - last <= 16, `${got.length - last} at once`);
		last = got.length;
		await give();
	}
	assert.equal(got.join(""), "+30-30".repeat(40));
});

test("a short key press does not wait for a queue slot between down and up", async () => {
	const { got, l, press, give } = slow();
	l.send(key(CTRL, true));
	for (let i = 0; i < 7; i++) press(A);
	press(48);
	assert.equal(got.length, 15, "leave the last slot free until the whole press fits");
	await give();
	assert.deepEqual(got.slice(15), ["+48", "-48"]);
});

test("the sign of an old connection does not count for the new one", async () => {
	const { got, l, press, click, signs, give } = slow();
	click();
	await give();
	press(A);
	const old = signs.splice(0);
	l.pause();
	l.clear();
	l.resume();
	assert.deepEqual(got, ["down", "up"], "the restored guest still needs to confirm the click");
	old.forEach((r) => r());
	await wait(0);
	assert.equal(got.length, 2, "the old answer cannot release the letter");
	await give();
	assert.deepEqual(got, ["down", "up", "+30", "-30"]);
	click();
	assert.equal(got.length, 4);
	await give();
	assert.deepEqual(got.slice(4), ["down"]);
	await give();
	assert.deepEqual(got.slice(4), ["down", "up"]);
});

test("a call after a key waits as long as the key does", () => {
	const got: string[] = [], l = new Line((m) => got.push(m.t));
	l.send(key(29, true));
	l.then(() => got.push("first"));
	l.pause();
	l.send(key(46, true));
	l.then(() => got.push("second"));
	assert.deepEqual(got, ["key", "first"]);
	l.resume();
	// Ctrl goes down again first.
	assert.deepEqual(got, ["key", "first", "key", "key", "second"]);
});

/** A line whose questions the test answers. */
function asked() {
	const sent: string[] = [], checks: unknown[] = [], answers: (() => void)[] = [], out: unknown[] = [];
	const l = new Line((m) => sent.push(m.t === "key" || m.t === "button" ? `${m.t}${m.code}${m.down ? "+" : "-"}` : m.t), () => {}, (check) => {
		checks.push(check);
		return new Promise<void>((ok) => answers.push(ok));
	}, (at) => out.push(at));
	const answer = async () => {
		answers.pop()!();
		await Promise.resolve();
	};
	return { l, sent, checks, out, answer };
}
const button = (down: boolean): Input => ({ t: "button", code: 272, down }), move = (x: number): Input => ({ t: "move", display: 0, x, y: 0.5, pixel: { x: x * 100, y: 50 } });

for (const replace of [false, true]) test(`a program must take a touch before the next letter, new worker: ${replace}`, async () => {
	const { l, sent, checks, answer } = asked();
	l.send({ t: "touch", points: [{ id: 0, x: 0.4, y: 0.5 }] });
	l.send({ t: "touch", points: [] });
	if (replace) l.pause();
	l.send(key(30, true));
	if (replace) {
		l.clear();
		l.resume();
	}
	assert.deepEqual(checks, replace ? ["client", "client"] : ["client"]);
	assert.deepEqual(sent, ["touch", "touch"]);
	await answer();
	assert.deepEqual(sent, ["touch", "touch", "key30+"]);
});

test("a letter waits for a program that hangs, until the user presses a button or a key for the window manager", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
	const { l, sent, out, answer } = asked();
	l.send(move(0.2));
	l.send(button(true));
	l.send(button(false));
	l.send(key(30, true));
	t.mock.timers.tick(60_000);
	assert.deepEqual([sent, out], [["move", "button272+"], []], "no time alone lets a letter go");
	l.send(move(0.8));
	l.send(button(true));
	assert.deepEqual(out, [{ x: 80, y: 50 }], "the guest looks which window that is");
	await answer();
	assert.deepEqual(sent, ["move", "button272+", "button272-"]);
	// It hangs still: the way out is the same press, and the wait is short.
	t.mock.timers.tick(200);
	assert.equal(out.length, 2);
	await answer();
	// The letter goes to the program for which it was, and then the press elsewhere.
	assert.deepEqual(sent.slice(3), ["key30+", "move"]);
	await answer();
	assert.deepEqual(sent.slice(5), ["button272+"]);
	l.send(key(56, true));
	l.send(key(15, true));
	t.mock.timers.tick(200);
	assert.equal(out.at(-1), null, "Alt+Tab");
	l.clear(false);
});

test("a click elsewhere waits for nobody when no letter stands before it", async () => {
	const { l, sent, out, answer } = asked();
	l.send(button(true));
	await answer();
	l.send(button(false));
	l.send(move(0.8));
	assert.deepEqual(out, []);
	l.send(button(true));
	assert.deepEqual(out, [{ x: 80, y: 50 }]);
	await answer();
	assert.deepEqual(sent, ["button272+", "button272-", "move", "button272+"]);
	l.clear(false);
});

test("a line that ended leaves no timer", () => {
	const timers = () => process.getActiveResourcesInfo().filter((r) => r === "Timeout").length, before = timers();
	const { l } = asked();
	l.send(button(true));
	pasteKeys(l);
	assert.equal(timers(), before + 2, "the question and the paste");
	l.clear(false);
	assert.equal(timers(), before);
});
