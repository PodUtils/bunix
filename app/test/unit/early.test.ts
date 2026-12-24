// SPDX-License-Identifier: 0BSD
// The first script stands in the page, and the rule for scripts lets exactly this one run.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { withEarly } from "../../early.ts";

const page = readFileSync(new URL("../../page/index.html", import.meta.url), "utf8");

test("the script is in the page with its own hash, and nothing else changes", () => {
	const code = "(()=>{self.a='$&$1'})();", out = withEarly(page, code), hash = createHash("sha256").update(/<script>([^]*?)<\/script>/.exec(out)![1]!).digest("base64");
	assert.ok(out.includes(`<script>${code}</script>`));
	assert.ok(out.includes(`script-src 'self' 'sha256-${hash}' blob:`));
	assert.ok(!out.includes("keys-early.js"));
	assert.equal(out.replace(` 'sha256-${hash}'`, "").replace(`<script>${code}</script>`, '<script src="%BASE%keys-early.js"></script>'), page);
});

test("a page or a script that does not fit stops the build", () => {
	assert.throws(() => withEarly(page.replace("%BASE%keys-early.js", "x.js"), "1"), /has not one/);
	assert.throws(() => withEarly(page.replace("script-src 'self'", ""), "1"), /has not one/);
	for (const bad of ["'</SCRIPT>'", "'<!--'"]) assert.throws(() => withEarly(page, bad), /cannot stand in a page/);
});
