#!/usr/bin/env node
// SPDX-License-Identifier: 0BSD
// One hash for all files of a site: their names and their content. Two
// directories with the same hash are the same site, wherever they were built.
//   node tools/site-hash.mjs DIR
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) {
	console.error("usage: site-hash.mjs DIR");
	process.exit(64);
}
const sha = (b) => createHash("sha256").update(b).digest("hex");
const names = readdirSync(dir, { recursive: true }).map((n) => String(n).replaceAll("\\", "/")).filter((n) => statSync(join(dir, n)).isFile()).sort((a, b) => (a < b ? -1 : 1));
// relay.json is a pass of some days for the relays. The one who serves the site makes it.
console.log(sha(names.filter((n) => n !== "relay.json").map((n) => `${sha(readFileSync(join(dir, n)))}  ${n}\n`).join("")));
