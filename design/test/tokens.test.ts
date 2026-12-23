// SPDX-License-Identifier: 0BSD
// The colours: one value in each of the three places, and enough contrast
// for each pair that the page uses.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { DYES } from "../src/draft.ts";

type Theme = Record<string, string>;
const root = join(import.meta.dirname, ".."), css = readFileSync(join(root, "css/tokens.css"), "utf8");
const json = JSON.parse(readFileSync(join(root, "tokens.json"), "utf8")) as { light: Theme; dark: Theme; dyes: Record<string, string[]>; terminal: Record<"light" | "dark", { background: string; foreground: string; colors: string[] }> };
/** The custom properties of a block that starts with `head`. */
const block = (head: string): Theme => { const at = css.indexOf(head), body = css.slice(at, css.indexOf("}", at)); return Object.fromEntries([...body.matchAll(/--([\w-]+): (#[0-9a-f]{6});/g)].map((m) => [m[1]!, m[2]!])); };

const light = (h: string): number => { const [r, g, b] = [1, 3, 5].map((i) => { const v = parseInt(h.slice(i, i + 2), 16) / 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }) as [number, number, number]; return .2126 * r + .7152 * g + .0722 * b; };
const contrast = (a: string, b: string): number => { const [x, y] = [light(a), light(b)].sort((p, q) => q - p) as [number, number]; return (x + .05) / (y + .05); };

test("the style sheet and the table have the same colours", () => {
	assert.deepEqual(block(":root {"), json.light);
	assert.deepEqual(block(":root[data-theme=dark] {"), json.dark);
	assert.deepEqual(block(":root:not([data-theme=light]) {"), json.dark);
	assert.deepEqual(DYES, json.dyes);
});

test("text can be read: 4.5 to 1", () => {
	for (const [name, t] of [["light", json.light], ["dark", json.dark]] as const) {
		for (const text of ["ink", "soft", "go", "bad", "warn"]) for (const on of ["ground", "field", "raised"]) {
			const c = contrast(t[text]!, t[on]!);
			assert.ok(c >= 4.5, `${name}: ${text} on ${on} is ${c.toFixed(2)}`);
		}
		for (const on of ["go", "go-over"]) assert.ok(contrast(t["go-ink"]!, t[on]!) >= 4.5, `${name}: go-ink on ${on}`);
	}
});

test("the terminal can be read: 4.5 to 1 for the colours of text", () => {
	for (const [name, t] of Object.entries(json.terminal)) {
		assert.equal(t.colors.length, 16);
		assert.ok(contrast(t.foreground, t.background) >= 7);
		// Black and white are for the ground behind a text too.
		for (const [i, c] of t.colors.entries()) if (i % 8 && i % 8 !== 7) assert.ok(contrast(c, t.background) >= 4.5, `${name}: colour ${i} is ${contrast(c, t.background).toFixed(2)}`);
	}
});
