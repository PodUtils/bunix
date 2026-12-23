// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { Keyboard, layouts, matchLayout } from "../../src/keys.ts";

const CODES: Record<string, number> = { ControlLeft: 29, AltRight: 100, KeyQ: 16, KeyC: 46, Delete: 111 };
type Step = [code: string, key: string, down: boolean, waitMs?: number];
/** What the guest sees of these keys: +CODE down, -CODE up. */
async function play(steps: Step[], windows = true): Promise<string> {
	const got: string[] = [], k = new Keyboard((c, down) => got.push(`${down ? "+" : "-"}${c}`), (c) => CODES[c], windows);
	for (const [code, key, down, waitMs] of steps) {
		if (waitMs) await new Promise((r) => setTimeout(r, waitMs));
		k.event({ code, key, repeat: false }, down);
	}
	await new Promise((r) => setTimeout(r, 90));
	return got.join(" ");
}

test("AltGr of Windows is one key, also when its event comes late", async () => {
	const german = (late: number): Step[] => [["ControlLeft", "Control", true], ["AltRight", "AltGraph", true, late], ["KeyQ", "@", true], ["KeyQ", "@", false], ["ControlLeft", "Control", false], ["AltRight", "AltGraph", false]];
	assert.equal(await play(german(0)), "+100 +16 -16 -100");
	assert.equal(await play(german(80)), "+29 -29 +100 +16 -16 -100");
});

test("Ctrl with the right Alt of a layout without AltGr keeps both keys", async () => {
	assert.equal(await play([["ControlLeft", "Control", true], ["AltRight", "Alt", true], ["Delete", "Delete", true], ["Delete", "Delete", false], ["AltRight", "Alt", false], ["ControlLeft", "Control", false]]), "+29 +100 +111 -111 -100 -29");
});

test("Ctrl alone, and Ctrl with a letter", async () => {
	assert.equal(await play([["ControlLeft", "Control", true], ["ControlLeft", "Control", false]]), "+29 -29");
	assert.equal(await play([["ControlLeft", "Control", true], ["KeyC", "c", true], ["KeyC", "c", false], ["ControlLeft", "Control", false]]), "+29 +46 -46 -29");
	assert.equal(await play([["ControlLeft", "Control", true], ["KeyC", "c", true]], false), "+29 +46");
});

test("each layout is the best match for its own keys", () => {
	const german = new Map(Object.entries({ KeyQ: "q", KeyW: "w", KeyY: "z", KeyZ: "y", KeyM: "m", Semicolon: "ö", Quote: "ä", BracketLeft: "ü", Minus: "ß", Digit2: "2", Slash: "-", IntlBackslash: "<", Backquote: "^" }));
	assert.equal(matchLayout(german)?.layout, "de");
	assert.equal(matchLayout(new Map([["KeyQ", "a"], ["KeyW", "z"], ["KeyZ", "w"], ["Digit2", "é"], ["Slash", "!"]]))?.layout, "fr");
	assert.ok(layouts.length > 15);
});
