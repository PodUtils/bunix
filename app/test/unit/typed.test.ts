// SPDX-License-Identifier: 0BSD
// What the user types before the shell goes on comes to the shell, all of it and in its order.
import assert from "node:assert/strict";
import { test } from "node:test";
import { bytesOf } from "../../src/key-bytes.ts";
import type { EarlyKeys } from "../../src/keys-early.ts";
import { asksForSecret, readable, Typed } from "../../src/typed.ts";
import { words } from "../../src/words.ts";

function typed(secret = false) {
	const early: EarlyKeys = { list: [], onTake: null }, got: string[] = [], shown: string[] = [], later: (() => void)[] = [];
	let focus = 0;
	const key = (keys: string) => (early.list.push({ keys }), early.onTake?.());
	early.list.push({ keys: "a" });
	const t = new Typed({ early, keys: (d) => got.push(d), pasted: (x) => `[${x}]`, focus: () => focus++, show: (x) => shown.push(x), secret: () => secret, later: (fn) => later.push(fn) });
	return { t, early, got, shown, later, key, focus: () => focus };
}

test("keys and a paste from before the page wait for the shell, and come in their order", () => {
	const { t, early, got, shown, key, focus } = typed();
	key("b");
	early.list.push({ paste: "x\ny" });
	early.onTake!();
	t.input("c");
	assert.deepEqual(got, []);
	assert.equal(shown.at(-1), words.typed("abx ⏎ yc"));
	t.runs(true);
	assert.deepEqual([got, shown.at(-1), focus()], [["a", "b", "[x\ny]", "c"], "", 1]);
	t.input("d");
	key("e");
	assert.deepEqual([got.slice(4), focus()], [["d", "e"], 2], "a key for nobody gives the terminal the focus");
});

test("the terminal answers a program at once, also while the keys wait", () => {
	const { t, got } = typed(), replies = ["\x1b[24;80R", "\x1b[?1;2c", "\x1b[>0;276;0c", "\x1b[0n", "\x1b[8;24;80t", "\x1b[?2004;1$y", "\x1b]11;rgb:00/00/00\x07", "\x1bP1$r0m\x1b\\", "\x1b[I", "\x1b[<0;3;4M"];
	for (const r of replies) t.input(r);
	assert.deepEqual(got, replies);
	for (const k of ["\x1b[A", "\x1b[3~", "\x1bP", "\x1b", "\x1bOP", "x"]) t.input(k);
	assert.deepEqual(got, replies, "keys wait");
});

test("a Linux that starts from its disk gets the keys at its first prompt, or after some time", () => {
	const enc = (x: string) => new TextEncoder().encode(x), a = typed();
	a.t.hold();
	a.t.runs(false);
	a.t.output(enc("[  OK  ] Reached target $ x\r\n"));
	assert.deepEqual(a.got, []);
	a.t.output(enc("user@debian:~\x1b[0m$ \x1b[K"));
	assert.deepEqual(a.got, ["a"]);
	const b = typed();
	b.t.hold();
	b.t.runs(false);
	const old = b.later.shift()!;
	// It starts again, and the time of the first start is over.
	b.t.hold();
	b.t.runs(false);
	old();
	assert.deepEqual(b.got, []);
	b.later.shift()!();
	assert.deepEqual(b.got, ["a"]);
});

test("a page without a Linux forgets the keys, and a password is not shown", () => {
	const a = typed(), b = typed(true);
	a.t.view("setup");
	a.t.runs(true);
	assert.deepEqual([a.got, a.shown.at(-1)], [[], ""]);
	b.key("b\x7fc");
	assert.equal(b.shown.at(-1), words.typed("••"));
	for (const [line, want] of [["[sudo] password for user:", true], ["Enter passphrase for key '/x': ", true], ["user@debian:~$ ", false], ["password: x", false]] as const) assert.equal(asksForSecret(line), want, line);
	assert.equal(readable([{ keys: "lss" }, { keys: "\x7f" }, { keys: "\x1b[A" }, { keys: "\r" }]), "ls ⏎ ");
});

test("the keys of a terminal, and none that means something for the browser", () => {
	const k = (key: string, o: object = {}) => bytesOf({ key, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, getModifierState: () => false, ...o });
	assert.deepEqual([k("a"), k("A", { shiftKey: true }), k("Enter"), k("Backspace"), k("ArrowUp"), k("é")], ["a", "A", "\r", "\x7f", "\x1b[A", "é"]);
	assert.deepEqual([k("c", { ctrlKey: true }), k("d", { ctrlKey: true })], ["\x03", "\x04"]);
	assert.equal(k("@", { ctrlKey: true, altKey: true, getModifierState: (m: string) => m === "AltGraph" }), "@", "AltGr");
	for (const [key, o] of [["r", { ctrlKey: true }], ["v", { ctrlKey: true }], ["F5", {}], ["Shift", {}], ["c", { metaKey: true }], ["ArrowLeft", { altKey: true }], ["Dead", {}]] as const) assert.equal(k(key, o), null, key);
});

test("the line about the rest of the system never says that all is here and something is missing", () => {
	assert.equal(words.rest("31 MB", "180 MB", false), "31 MB of 180 MB of the system is here");
	assert.equal(words.rest("180 MB", "180 MB", false), "");
	assert.match(words.rest("180 MB", "180 MB", true), /^Almost all of 180 MB of the system is here\. The site isn't sending/);
});
