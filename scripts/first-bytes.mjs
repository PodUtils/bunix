#!/usr/bin/env node
// SPDX-License-Identifier: 0BSD
// Does a new user load more before the first prompt than in the version that is
// up? The started machine of a site is made from a running Linux. Work that
// Linux does by chance at that moment makes it larger, each new user pays for
// that, and no test of the machine sees it. So the build of the site asks.
//
//   node scripts/first-bytes.mjs SITE_DIR [URL]     default: https://bunix.ajam.dev/
//
// For each system that both versions have: the started machine ("golden") and
// all that a start needs (firstBytes) may be LIMIT larger. A growth that is
// wanted gets an entry in scripts/first-bytes.json, with its reason. It counts
// only against the public build that it names, so it ends with the next one.
//   { "against": "bec78e4bff28", "firstMB": 60, "goldenMB": 33, "why": "..." }
// Exit codes: 0 good, 1 larger, 2 the public version did not answer, 64 usage.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const LIMIT = 1.05, [dir, url = "https://bunix.ajam.dev/"] = process.argv.slice(2);
if (!dir || !existsSync(join(dir, "site.json"))) {
	console.error("usage: first-bytes.mjs SITE_DIR [URL]");
	process.exit(64);
}
const mb = (n) => (n / 1e6).toFixed(1), read = (f) => JSON.parse(readFileSync(f, "utf8"));
async function get(path) {
	for (let i = 1; ; i++) try {
		const r = await fetch(new URL(path, url), { signal: AbortSignal.timeout(30_000) });
		if (!r.ok) throw new Error(`HTTP ${r.status}`);
		return await r.json();
	} catch (e) {
		if (i === 4) {
			console.error(`first-bytes: ${path} of the public version: ${e.message}`);
			process.exit(2);
		}
		await new Promise((done) => setTimeout(done, i * 5000));
	}
}
const sizes = (release) => Object.fromEntries(Object.entries(release.systems).map(([id, s]) => [id, { first: s.firstBytes, golden: s.golden ? release.parts[s.golden].bytes : 0 }]));
const mine = read(join(dir, "site.json")), up = await get("site.json");
const now = sizes(read(join(dir, `c/${mine.release}/release.json`))), was = sizes(await get(`c/${up.release}/release.json`));
const file = join(import.meta.dirname, "first-bytes.json"), wanted = existsSync(file) ? read(file).find((w) => w.against === up.build) : undefined;
let bad = 0;
for (const [id, n] of Object.entries(now)) {
	const w = was[id];
	if (!w) {
		console.log(`first-bytes: ${id}: the public version does not have it`);
		continue;
	}
	for (const [what, words, most] of [["first", "all that a start needs", wanted?.firstMB], ["golden", "the started machine", wanted?.goldenMB]]) {
		const limit = Math.max(w[what] * LIMIT, (most ?? 0) * 1e6), good = n[what] <= limit;
		if (!good) bad++;
		console.log(`first-bytes: ${id}: ${words}: ${mb(n[what])} MB, public ${mb(w[what])} MB (${up.build}), at most ${mb(limit)} MB${most ? `, wanted: ${wanted.why}` : ""}: ${good ? "good" : "TOO MUCH"}`);
	}
}
process.exit(bad ? 1 : 0);
