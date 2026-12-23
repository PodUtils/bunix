#!/usr/bin/env node
// SPDX-License-Identifier: 0BSD
// Publish a packed site at https://bunix.ajam.dev: a Cloudflare Worker with
// static files (wrangler.jsonc). scripts/publish-site.sh calls this on a PC
// that gh and wrangler know. No credential of Cloudflare is in GitHub.
//
//   node deploy/deploy.mjs SITE.tar [--commit SHA] [--check]
//
//   --check   make and check what would go up, and publish nothing
//
// The files of the site do not change here. A deployment removes each file
// that it does not have, and a machine of a user needs the files of its
// release. So the content of all releases goes up each time, from the store
// (content.mjs), and the deployment stops when something is missing there.
// deploy/kept saves the download on this PC; it can be removed at any time.
// Exit codes: 0 done, 1 a step failed, 64 usage.

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { checkSite, Fault, isDigest, restore, restorePage, run, stored, unpack } from "./content.mjs";

/** What Cloudflare takes: 25 MiB for one file, 20,000 files on the free plan. */
const MAX_BYTES = 25 * 1048576, MAX_FILES = 20_000;
/** Builds of the page beside the new one, for tabs that are open. */
const OLD_BUILDS = 2;
const LIVE = "https://bunix.ajam.dev/";
const here = import.meta.dirname, root = join(here, ".."), out = join(here, "site"), kept = join(here, "kept/c");

/** A file of the site that is up; null when it is not there. */
async function live(path) {
	for (let n = 1; ; n++) {
		const r = await fetch(new URL(path, LIVE), { cache: "no-store" }).catch(() => null);
		if (r?.ok) return JSON.parse(await r.text());
		if (r?.status === 404) return null;
		if (n === 5) throw new Fault(`cannot read ${path} of the site that is up`);
		await new Promise((done) => setTimeout(done, n * 2000));
	}
}

async function main() {
	const { values: v, positionals } = parseArgs({ allowPositionals: true, options: { commit: { type: "string" }, check: { type: "boolean" } } });
	if (positionals.length !== 1 || !existsSync(positionals[0])) {
		console.error("usage: deploy.mjs SITE.tar [--commit SHA] [--check]");
		return 64;
	}
	if (!v.check && !existsSync(join(here, "node_modules/wrangler"))) throw new Fault("no wrangler: run npm ci --ignore-scripts in deploy/");
	rmSync(out, { recursive: true, force: true });
	mkdirSync(kept, { recursive: true });
	unpack(readFileSync(resolve(positionals[0])), out);
	const { site, release } = checkSite(out);
	if (existsSync(join(out, "relay.json"))) throw new Fault("the site has a relay.json: its token must not go public with the files");
	if (!/Test version/.test(readFileSync(join(out, "index.html"), "utf8"))) throw new Fault("the page does not say that it is a test version");
	run(process.platform === "win32" ? "python" : "python3", ["-I", join(root, "scripts/private-names.py"), "--files", out], { stdio: "inherit" });

	// --- the releases and builds that machines and open tabs still need -------------------

	const names = stored(), releases = names.map((n) => /^release-([0-9a-f]{64})\.json$/.exec(n)?.[1]).filter(Boolean);
	if (!releases.includes(site.release)) throw new Fault(`the store does not have the release ${site.release.slice(0, 12)}: run keep.yml for this site first`);
	const up = await live("site.json"), list = await live("releases.json");
	for (const d of [up?.release, ...(list?.releases ?? [])]) if (isDigest(d) && !releases.includes(d)) throw new Fault(`the release ${d.slice(0, 12)} is up, and the store does not have it`);
	for (const d of releases) if (d !== site.release) await restore(d, join(out, "c"), kept);
	const builds = [...new Set([site.build, up?.build, ...(list?.builds ?? [])])].filter((b) => names.includes(`page-${b}.tar`)).slice(0, 1 + OLD_BUILDS);
	for (const b of builds) await restorePage(b, out);
	const order = [site.release, ...releases.filter((d) => d !== site.release)];
	writeFileSync(join(out, "releases.json"), `${JSON.stringify({ format: 1, releases: order, builds })}\n`);

	const files = readdirSync(out, { recursive: true }).filter((f) => statSync(join(out, f)).isFile()), big = files.filter((f) => statSync(join(out, f)).size > MAX_BYTES);
	if (big.length) throw new Fault(`more than 25 MiB: ${big.join(" ")}. Build with a smaller PIECE_KIB`);
	if (files.length > MAX_FILES) throw new Fault(`${files.length} files, and the host takes ${MAX_FILES}. Which old releases can go is a decision of the owner`);
	console.log(`deploy: ${v.commit ? `commit ${v.commit.slice(0, 12)}, ` : ""}build ${site.build}, release ${site.release.slice(0, 12)} (${release.title}); with ${releases.length} releases and ${builds.length} builds: ${files.length} files, ${(files.reduce((n, f) => n + statSync(join(out, f)).size, 0) / 1e6).toFixed(0)} MB`);
	if (v.check) return 0;
	// wrangler from its own lock file, and with no shell: the shell of Windows cuts an argument at its spaces.
	run(process.execPath, [join(here, "node_modules/wrangler/bin/wrangler.js"), "deploy", ...(v.commit ? ["--message", `commit ${v.commit}`] : [])], { cwd: here, stdio: "inherit", env: { ...process.env, WRANGLER_SEND_METRICS: "false" } });
	return 0;
}

main().then((code) => process.exit(code), (e) => {
	console.error(e instanceof Fault ? `deploy: ${e.message}` : e);
	process.exit(1);
});
