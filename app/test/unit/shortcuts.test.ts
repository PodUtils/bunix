// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { isShortcut, SHORTCUTS } from "../../src/shortcuts.ts";

const press = (code: string, more: object = {}, graph = false) => ({ code, ctrlKey: true, altKey: true, shiftKey: false, metaKey: false, getModifierState: (k: string) => graph && k === "AltGraph", ...more });

test("the shortcut of the full screen", () => {
	const [first] = Object.keys(SHORTCUTS);
	assert.equal(first, "Ctrl+Alt+Enter");
	assert.equal(isShortcut(press("Enter"), first!), true);
	assert.equal(isShortcut(press("NumpadEnter"), first!), true);
	assert.equal(isShortcut(press("Home"), first!), false);
	assert.equal(isShortcut(press("Home"), "Ctrl+Alt+Home"), true);
	for (const k of ["shiftKey", "metaKey"]) assert.equal(isShortcut(press("Enter", { [k]: true }), first!), false, k);
	for (const k of ["ctrlKey", "altKey"]) assert.equal(isShortcut(press("Enter", { [k]: false }), first!), false, k);
	assert.equal(isShortcut(press("Enter", {}, true), first!), false, "AltGr writes signs");
	assert.equal(isShortcut(press("Enter"), "toString"), false, "a name from a broken note");
});
