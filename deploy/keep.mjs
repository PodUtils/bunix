#!/usr/bin/env node
// SPDX-License-Identifier: 0BSD
// Put the content of a tested site into the store (content.mjs), before it
// goes public. keep.yml calls this. A file that is in the store stays as it is.
//
//   node deploy/keep.mjs SITE_DIR SOURCES_DIR
//
// SOURCES_DIR has SOURCES.md and the source archives of the binary files.
// It needs gh with the right to write, and tar of GNU.
// Exit codes: 0 done, 1 a step failed, 64 usage.

import { existsSync, mkdtempSync, readdirSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkSite, Fault, pack, REPO, run, stored, TAG } from "./content.mjs";

const [dir, sources] = process.argv.slice(2);
if (!dir || !sources || !existsSync(join(dir, "site.json")) || !existsSync(join(sources, "SOURCES.md"))) {
	console.error("usage: keep.mjs SITE_DIR SOURCES_DIR");
	process.exit(64);
}
try {
	const { site, release } = checkSite(dir), have = new Set(stored()), tmp = mkdtempSync(join(tmpdir(), "keep-")), short = site.release.slice(0, 12);
	const put = (name, make) => {
		if (have.has(name)) return console.log(`keep: ${name} is there`);
		make(join(tmp, name));
		run("gh", ["release", "upload", TAG, "-R", REPO, join(tmp, name)]);
		console.log(`keep: ${name}`);
	};
	for (const d of Object.keys(release.parts)) put(`part-${d}.tar`, (to) => pack(join(dir, "c"), d, to));
	put(`page-${site.build}.tar`, (to) => pack(join(dir, "p"), site.build, to));
	for (const f of readdirSync(sources).filter((n) => n.startsWith("source-"))) put(f, (to) => copyFileSync(join(sources, f), to));
	put(`SOURCES-${short}.md`, (to) => copyFileSync(join(sources, "SOURCES.md"), to));
	// The manifest is last: a release that the store lists is complete.
	put(`release-${site.release}.json`, (to) => copyFileSync(join(dir, "c", site.release, "release.json"), to));
} catch (e) {
	if (!(e instanceof Fault)) throw e;
	console.error(`keep: ${e.message}`);
	process.exit(1);
}
