// SPDX-License-Identifier: 0BSD
// Restore the complete public site used for the first-visit comparison.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { checkPart, sha256, unpack } from "../../../deploy/content.mjs";

import { builds, parts as sums } from "./reference-pins.mjs";

const build = process.argv[3] ?? "26a866ed03db";
if (!Object.hasOwn(builds, build)) throw Error("Unknown public build. Choose " + Object.keys(builds).join(", "));
const { run, release, siteSum, pageSum } = builds[build];

async function file(name, sum) {
	const url = "https://github.com/PodUtils/bunix/releases/download/content/" + name;
	let failure;
	for (const prefix of ["https://fetch.web.pkgforge.dev/", ""]) {
		for (let attempt = 0; attempt < 2; attempt++) {
			try {
				const response = await fetch(prefix + url + "?n=" + crypto.randomUUID(), { signal: AbortSignal.timeout(120000) });
				if (!response.ok) {
					await response.body?.cancel();
					throw Error("HTTP " + response.status);
				}
				const bytes = Buffer.from(await response.arrayBuffer());
				assert.equal(sha256(bytes), sum, "wrong bytes for " + name);
				return bytes;
			} catch (error) {
				failure = error;
				if (!attempt) await wait(1000);
			}
		}
	}
	throw Error("Could not restore " + name, { cause: failure });
}

if (!process.argv[2]) throw Error("Pass a new directory for the comparison site.");
const out = resolve(process.argv[2]);
if (existsSync(out)) throw Error("The comparison directory already exists.");
const tmp = mkdtempSync(join(dirname(out), "reference-"));
try {
	unpack(await file(`site-${run}.tar`, siteSum), tmp);
	const site = JSON.parse(readFileSync(join(tmp, "site.json"), "utf8"));
	assert.equal(site.build, build);
	assert.equal(site.release, release);
	unpack(await file("page-" + build + ".tar", pageSum), join(tmp, "p"));
	const manifest = await file("release-" + release + ".json", release);
	const content = join(tmp, "c");
	mkdirSync(join(content, release), { recursive: true });
	writeFileSync(join(content, release, "release.json"), manifest);
	const { parts } = JSON.parse(manifest);
	assert.ok(Object.keys(parts).length, "the release has no parts");
	for (const [digest, part] of Object.entries(parts)) {
		assert.ok(Object.hasOwn(sums, digest), "no archive hash for " + digest);
		unpack(await file("part-" + digest + ".tar", sums[digest]), content);
		checkPart(content, digest, part);
	}
	renameSync(tmp, out);
	console.log("Restored public build " + build + " with " + Object.keys(parts).length + " verified parts.");
} finally { rmSync(tmp, { recursive: true, force: true }); }
