#!/usr/bin/env node
// SPDX-License-Identifier: 0BSD
// Put the test page together: its files, one part of 16 MiB with random
// bytes, and their hashes.   node scripts/host-test/make.mjs OUT
import { createHash, randomBytes } from "node:crypto";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const out = process.argv[2];
if (!out) {
	console.error("usage: make.mjs OUT");
	process.exit(64);
}
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
mkdirSync(out, { recursive: true });
for (const f of ["index.html", "sw.js", "test.js", "worker.js"]) copyFileSync(join(import.meta.dirname, f), join(out, f));
const part = randomBytes(16 * 1048576), name = `part-${sha256(part).slice(0, 16)}`;
writeFileSync(join(out, name), part);
writeFileSync(join(out, "parts.json"), `${JSON.stringify({ name, sha256: sha256(part), range: sha256(part.subarray(1_000_000, 1_100_000)) })}\n`);
