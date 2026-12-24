// SPDX-License-Identifier: 0BSD
// The line "Test version" comes into the page after the build. The service
// worker must keep that page all the same: without it nothing starts offline.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const { label } = await import(new URL("../../../scripts/label-testing.mjs", import.meta.url).href) as { label(file: string): void };
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

test("the list of the service worker has the hash of the labelled page", () => {
	const dir = mkdtempSync(join(tmpdir(), "label-")), page = join(dir, "index.html"), sw = join(dir, "sw.js");
	const plain = '<title>bunix</title><header id="top"></header>', other = sha256("other");
	try {
		writeFileSync(page, plain);
		writeFileSync(sw, JSON.stringify({ "./": sha256(plain), "site.json": other }));
		label(page);
		const now = readFileSync(page, "utf8");
		assert.match(now, /<title>Test version: bunix<\/title><p id="testing">[^]*<\/p>\s*<header id="top">/);
		assert.deepEqual(JSON.parse(readFileSync(sw, "utf8")), { "./": sha256(now), "site.json": other });
		// A worker that does not know the page: nothing is changed.
		writeFileSync(sw, "{}");
		assert.throws(() => label(page), /has no place|does not have the hash/);
		assert.equal(readFileSync(page, "utf8"), now);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
