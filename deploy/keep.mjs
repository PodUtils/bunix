#!/usr/bin/env node
// SPDX-License-Identifier: 0BSD
// Put the content of a tested site into the store (content.mjs), before it
// goes public. keep.yml calls this. A file that is in the store stays as it is.
//
//   node deploy/keep.mjs SITE_DIR SOURCES_DIR RUN
//
// SOURCES_DIR has SOURCES.md, and the source archives and the configurations
// of the binary files. RUN is the run of site.yml that made the site.
// It needs gh with the right to write, and tar of GNU.
// Exit codes: 0 done, 1 a step failed, 64 usage.

import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkPart, checkSite, download, Fault, inventory, pack, REPO, run, sha256, TAG, unpack } from "./content.mjs";

/** What a release of GitHub takes: 1000 files, each below 2 GiB. */
const MAX_FILES = 1000, MAX_BYTES = 2 ** 31;

const [dir, sources, no] = process.argv.slice(2);
if (!dir || !sources || !/^[0-9]+$/.test(no ?? "") || !existsSync(join(dir, "site.json")) || !existsSync(join(sources, "SOURCES.md"))) {
	console.error("usage: keep.mjs SITE_DIR SOURCES_DIR RUN");
	process.exit(64);
}
const tmp = mkdtempSync(join(tmpdir(), "keep-"));

async function main() {
	const { site, release } = checkSite(dir), have = new Map(inventory().map((a) => [a.name, a])), todo = [];
	/** Make the file, and compare it with the one that the store has. */
	const put = async (name, make, same) => {
		const at = join(tmp, name), a = have.get(name);
		make(at);
		if (a?.state === "uploaded") {
			// Another tar can pack the same files in another way, so `same` looks into the file of the store.
			if (a.digest !== sha256(readFileSync(at)) && !(await same?.(name))) throw new Fault(`${name} is in the store with other bytes`);
			console.log(`keep: ${name} is there`);
			rmSync(at);
		} else todo.push([name, at, a]);
	};
	for (const [d, p] of Object.entries(release.parts)) await put(`part-${d}.tar`, (to) => pack(join(dir, "c"), d, to), async (name) => {
		const old = join(tmp, "old");
		unpack(await download(name), old);
		checkPart(old, d, p);
		rmSync(old, { recursive: true });
		return true;
	});
	await put(`page-${site.build}.tar`, (to) => pack(join(dir, "p"), site.build, to));
	await put(`site-${no}.tar`, (to) => pack(dir, ".", to, "--exclude=./c"));
	for (const f of readdirSync(sources).filter((n) => /^source-/.test(n))) await put(f, (to) => copyFileSync(join(sources, f), to));
	// Each kernel has a configuration with the same name, so its hash is in the name here.
	for (const f of readdirSync(sources).filter((n) => /^config-/.test(n))) await put(`${f}-${sha256(readFileSync(join(sources, f))).slice(0, 12)}`, (to) => copyFileSync(join(sources, f), to));
	await put(`SOURCES-${site.release.slice(0, 12)}.md`, (to) => copyFileSync(join(sources, "SOURCES.md"), to));
	// The manifest is last: a release that the store lists is complete.
	await put(`release-${site.release}.json`, (to) => copyFileSync(join(dir, "c", site.release, "release.json"), to));

	// All or nothing: a store that is full must not take a half of a release.
	const big = todo.filter(([, at]) => statSync(at).size >= MAX_BYTES).map(([name]) => name);
	if (big.length) throw new Fault(`2 GiB or more: ${big.join(" ")}`);
	if (have.size + todo.length > MAX_FILES) throw new Fault(`the store has ${have.size} files, ${todo.length} are new, and it takes ${MAX_FILES}. It needs a second release`);
	for (const [name, at, broken] of todo) {
		// An upload that broke keeps its name, and nobody can read it.
		if (broken) run("gh", ["api", "-X", "DELETE", `repos/${REPO}/releases/assets/${broken.no}`]);
		run("gh", ["release", "upload", TAG, "-R", REPO, at]);
		console.log(`keep: ${name}`);
	}
	const now = new Map(inventory().map((a) => [a.name, a]));
	for (const [name, at] of todo) if (now.get(name)?.state !== "uploaded" || now.get(name).digest !== sha256(readFileSync(at))) throw new Fault(`${name} did not arrive as it is`);
}

main().then(() => 0, (e) => {
	if (!(e instanceof Fault)) throw e;
	console.error(`keep: ${e.message}`);
	return 1;
}).finally(() => rmSync(tmp, { recursive: true, force: true })).then((code) => process.exit(code));
