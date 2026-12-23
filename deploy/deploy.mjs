#!/usr/bin/env node
// SPDX-License-Identifier: 0BSD
// Publish a packed site at https://bunix.ajam.dev: a Cloudflare Worker with
// static files (wrangler.jsonc). scripts/publish-site.sh calls this on a PC
// that gh and wrangler know. No credential of Cloudflare is in GitHub.
//
//   node deploy/deploy.mjs SITE.tar --run RUN [--commit SHA] [--check | --stage]
//   node deploy/deploy.mjs --run RUN [--check | --stage]
//
//   --run     the run of site.yml that made the site. With no SITE.tar, its
//             tested site comes from the store: the way back
//   --check   make and check what would go up, and publish nothing
//   --stage   publish the new content beside the page that is up, and fill the
//             second source (R2). No user sees it, because nothing names it.
//             Then each part can be asked for from several places, before
//             the page of the new version goes up (scripts/publish-site.sh).
//
// The files of the site do not change here. A deployment removes each file
// that it does not have, and a machine of a user needs the files of its
// release. So the content of all releases goes up each time, from the store
// (content.mjs), and the deployment stops when something is missing there.
// deploy/kept saves the download on this PC; it can be removed at any time.
// Exit codes: 0 done, 1 a step failed, 64 usage.

import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { checkSite, Fault, HEADERS, list, REDIRECTS, restore, restorePage, restoreSite, restoreVersion, run, stored, unpack, versionsOf, wanted } from "./content.mjs";

/** What Cloudflare takes: 25 MiB for one file, 20,000 files on the free plan. */
const MAX_BYTES = 25 * 1048576, MAX_FILES = 20_000;
/** Builds of the page beside the new one, for tabs that are open. One has 0.6 MB in 6 files. */
const OLD_BUILDS = 30;
const LIVE = "https://bunix.ajam.dev/";
const here = import.meta.dirname, root = join(here, ".."), out = join(here, "site"), kept = join(here, "kept/c");

/** A file of the site that is up; null when it is not there. */
async function liveBytes(path) {
	for (let n = 1; ; n++) {
		const r = await fetch(new URL(path, LIVE), { cache: "no-store" }).catch(() => null);
		if (r?.ok) return Buffer.from(await r.arrayBuffer());
		if (r?.status === 404) return null;
		if (n === 5) throw new Fault(`cannot read ${path} of the site that is up`);
		await new Promise((done) => setTimeout(done, n * 2000));
	}
}

const live = async (path) => { const b = await liveBytes(path); return b && JSON.parse(b); };

const wrangler = (args) => [join(here, "node_modules/wrangler/bin/wrangler.js"), ...args];

/** Put each file of c/ that the second source does not have into it. */
async function fillSpare() {
	const todo = [], names = readdirSync(join(out, "c"), { recursive: true }).map((f) => `c/${f.replaceAll("\\", "/")}`).filter((f) => statSync(join(out, f)).isFile());
	const each = (list, work) => Promise.all(Array.from({ length: 8 }, async () => { for (let x; (x = list.shift()) !== undefined;) await work(x); }));
	await each([...names], async (f) => {
		const r = await fetch(new URL(`r/${f}`, LIVE), { method: "HEAD", cache: "no-store" }).catch(() => null), size = statSync(join(out, f)).size;
		if (r?.status !== 200 || Number(r.headers.get("content-length") ?? size) !== size) todo.push(f);
	});
	const n = todo.length;
	await each(todo, async (f) => {
		for (let k = 1; ; k++) {
			const code = await new Promise((done) => spawn(process.execPath, wrangler(["r2", "object", "put", `bunix-content/${f}`, "--file", join(out, f), "--remote"]), { cwd: here, stdio: "ignore", env: { ...process.env, WRANGLER_SEND_METRICS: "false" } }).on("exit", done).on("error", () => done(-1)));
			if (code === 0) return;
			if (k === 4) throw new Fault(`cannot put ${f} into the second source`);
		}
	});
	console.log(`deploy: the second source got ${n} of ${names.length} files`);
}

async function main() {
	const { values: v, positionals } = parseArgs({ allowPositionals: true, options: { commit: { type: "string" }, check: { type: "boolean" }, stage: { type: "boolean" }, run: { type: "string" } } });
	if (!v.run || positionals.length > 1 || (positionals.length && !existsSync(positionals[0]))) {
		console.error("usage: deploy.mjs [SITE.tar] --run RUN [--commit SHA] [--check | --stage]");
		return 64;
	}
	if (!v.check && !existsSync(join(here, "node_modules/wrangler"))) throw new Fault("no wrangler: run npm ci --ignore-scripts in deploy/");
	rmSync(out, { recursive: true, force: true });
	mkdirSync(kept, { recursive: true });
	const names = stored();
	if (!positionals.length) await restoreSite(v.run, out, kept);
	else unpack(readFileSync(resolve(positionals[0])), out);
	const { site, release } = checkSite(out);
	if (existsSync(join(out, "relay.json"))) throw new Fault("the site has a relay.json: its token must not go public with the files");
	if (!/Test version/.test(readFileSync(join(out, "index.html"), "utf8"))) throw new Fault("the page does not say that it is a test version");
	const scan = (dir) => run(process.platform === "win32" ? "python" : "python3", ["-I", join(root, "scripts/private-names.py"), "--files", dir], { stdio: "inherit" });
	scan(out);

	// --- the releases and builds that machines and open tabs still need -------------------

	const up = await live("site.json"), before = await live("releases.json"), all = [[site.release, release]];
	const { releases, builds } = wanted(names, site, up, before, OLD_BUILDS);
	for (const d of releases) if (d !== site.release) all.push([d, await restore(d, join(out, "c"), kept)]);
	for (const b of builds) await restorePage(b, out);
	const versions = versionsOf(site, release, v.run, before);
	for (const x of versions.slice(1)) {
		if (!releases.includes(x.release)) throw new Fault(`the version ${x.build} needs the release ${x.release.slice(0, 12)}, which does not go up`);
		await restoreVersion(x, out);
	}
	if (versions.length > 1) scan(join(out, "v"));
	writeFileSync(join(out, "_redirects"), REDIRECTS);
	appendFileSync(join(out, "_headers"), HEADERS);
	scan(join(out, "p"));
	writeFileSync(join(out, "releases.json"), `${JSON.stringify(list(all, builds, versions))}\n`);

	const files = readdirSync(out, { recursive: true }).filter((f) => statSync(join(out, f)).isFile()), big = files.filter((f) => statSync(join(out, f)).size > MAX_BYTES);
	if (big.length) throw new Fault(`more than 25 MiB: ${big.join(" ")}. Build with a smaller PIECE_KIB`);
	if (files.length > MAX_FILES) throw new Fault(`${files.length} files, and the host takes ${MAX_FILES}. Which old releases can go is a decision of the owner`);
	console.log(`deploy: ${v.commit ? `commit ${v.commit.slice(0, 12)}, ` : ""}build ${site.build}, release ${site.release.slice(0, 12)} (${release.title}); with ${releases.length} releases and ${builds.length} builds, ${versions.length - 1} old versions: ${files.length} files, ${(files.reduce((n, f) => n + statSync(join(out, f)).size, 0) / 1e6).toFixed(0)} MB`);
	if (v.check) return 0;
	if (v.stage) {
		await fillSpare();
		// The page of the version that is up, with the content of the new one beside it.
		if (up) for (const f of ["index.html", "sw.js", ...up.shell.filter((s) => s !== "./" && !/^[pc]\//.test(s))]) writeFileSync(join(out, f), await liveBytes(f === "index.html" ? "./" : f) ?? (() => { throw new Fault(`the site that is up has no ${f}`); })());
		if (before) writeFileSync(join(out, "releases.json"), JSON.stringify(before));
	}
	// A deployment removes what it does not have, so nobody may have published since the list was read.
	const same = JSON.stringify([await live("site.json"), await live("releases.json")]) === JSON.stringify([up, before]);
	if (!same) throw new Fault("another version came up in the meantime. Start again");
	// wrangler from its own lock file, and with no shell: the shell of Windows cuts an argument at its spaces.
	run(process.execPath, wrangler(["deploy", ...(v.commit ? ["--message", `commit ${v.commit}${v.stage ? ", content only" : ""}`] : [])]), { cwd: here, stdio: "inherit", env: { ...process.env, WRANGLER_SEND_METRICS: "false" } });
	return 0;
}

main().then((code) => process.exit(code), (e) => {
	console.error(e instanceof Fault ? `deploy: ${e.message}` : e);
	process.exit(1);
});
