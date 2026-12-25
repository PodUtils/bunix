#!/usr/bin/env node
// SPDX-License-Identifier: 0BSD
// Does each hash in the list of the service worker fit its file?
//
//   node scripts/check-list.mjs SITE_DIR
//
// sw.js keeps a file for a visit without a line only when it has the hash of
// its list. A step that changes a file after the build, and not the list,
// takes that visit away from every user, and the page says nothing. So this
// runs after the last change (site.yml, tools/own-build), and before each
// upload (deploy/content.mjs).
// Exit codes: 0 all fit, 1 one does not, 64 usage.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** What is wrong, one line for each file. */
export function misfits(dir) {
	const { build } = JSON.parse(readFileSync(join(dir, "site.json"), "utf8")), bad = [];
	const list = [...readFileSync(join(dir, "sw.js"), "utf8").matchAll(/"([^"\n]+)":"([0-9a-f]{64})"/g)].map(([, path, hash]) => [path, hash]);
	if (!list.some(([path]) => path === `p/${build}/app.js`)) return ["sw.js has no list with the hash of app.js: did its form change?"];
	for (const [path, hash] of list) {
		const at = path === "./" ? "index.html" : path, file = [join(dir, at), join(dir, "p", build, at)].find((f) => existsSync(f));
		if (!file) bad.push(`${path}: sw.js names it, and the site does not have it`);
		else if (createHash("sha256").update(readFileSync(file)).digest("hex") !== hash) bad.push(`${path}: it changed after sw.js got its hash, so no browser keeps it`);
	}
	return bad;
}

if (import.meta.main) {
	const dir = process.argv[2];
	if (!dir || !existsSync(join(dir, "site.json"))) {
		console.error("usage: check-list.mjs SITE_DIR");
		process.exit(64);
	}
	const bad = misfits(dir);
	for (const b of bad) console.error(`check-list: ${b}`);
	process.exit(bad.length ? 1 : 0);
}
