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
//   --worker COMMIT   the Worker and its settings of that commit, for the way back
//   --since FILE      what was up before back.mjs: its releases stay public
//   --record FILE     write there what went up, for site-RUN.json of the store
//   --test ADDRESS    a Worker of its own for a test, never the public one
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
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { checkSite, Fault, list, restore, restorePage, restoreSite, run, stored, unpack, wanted } from "./content.mjs";
import { host } from "./host.mjs";

/** What Cloudflare takes: 25 MiB for one file, 20,000 files on the free plan. */
const MAX_BYTES = 25 * 1048576, MAX_FILES = 20_000;
/** Builds of the page beside the new one, for tabs that are open. One has 0.6 MB in 6 files. */
const OLD_BUILDS = 30;
const here = import.meta.dirname, root = join(here, ".."), kept = join(here, "kept/c");

/** Put each file of c/ that the second source does not have into it. */
async function fillSpare(h, out) {
	const todo = [], names = readdirSync(join(out, "c"), { recursive: true }).map((f) => `c/${f.replaceAll("\\", "/")}`).filter((f) => statSync(join(out, f)).isFile());
	const each = (list, work) => Promise.all(Array.from({ length: 8 }, async () => { for (let x; (x = list.shift()) !== undefined;) await work(x); }));
	await each([...names], async (f) => {
		const r = await fetch(new URL(`r/${f}`, h.url), { method: "HEAD", cache: "no-store" }).catch(() => null), size = statSync(join(out, f)).size;
		if (r?.status !== 200 || Number(r.headers.get("content-length") ?? size) !== size) todo.push(f);
	});
	const n = todo.length;
	await each(todo, async (f) => {
		for (let k = 1; ; k++) {
			const code = await new Promise((done) => spawn(process.execPath, [join(here, "node_modules/wrangler/bin/wrangler.js"), "r2", "object", "put", `bunix-content/${f}`, "--file", join(out, f), "--remote"], { cwd: here, stdio: "ignore", env: { ...process.env, WRANGLER_SEND_METRICS: "false" } }).on("exit", done).on("error", () => done(-1)));
			if (code === 0) return;
			if (k === 4) throw new Fault(`cannot put ${f} into the second source`);
		}
	});
	console.log(`deploy: the second source got ${n} of ${names.length} files`);
}

async function main() {
	const { values: v, positionals } = parseArgs({ allowPositionals: true, options: { commit: { type: "string" }, check: { type: "boolean" }, stage: { type: "boolean" }, run: { type: "string" }, worker: { type: "string" }, since: { type: "string" }, record: { type: "string" }, test: { type: "string" } } });
	if (!v.run || positionals.length > 1 || (positionals.length && !existsSync(positionals[0]))) {
		console.error("usage: deploy.mjs [SITE.tar] --run RUN [--commit SHA] [--worker COMMIT] [--since FILE] [--record FILE] [--test ADDRESS] [--check | --stage]");
		return 64;
	}
	if (!v.check && !existsSync(join(here, "node_modules/wrangler"))) throw new Fault("no wrangler: run npm ci --ignore-scripts in deploy/");
	const h = host({ test: v.test, commit: v.worker }), out = h.out;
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

	const up = await h.json("site.json"), before = await h.json("releases.json"), all = [[site.release, release]];
	// After back.mjs an old version is up, and it does not know the releases that came after it.
	const since = v.since ? JSON.parse(readFileSync(v.since, "utf8")) : { site: up, releases: before };
	const { releases, builds } = wanted(names, site, since.site, since.releases, OLD_BUILDS);
	for (const d of releases) if (d !== site.release) all.push([d, await restore(d, join(out, "c"), kept)]);
	for (const b of builds) await restorePage(b, out);
	scan(join(out, "p"));
	writeFileSync(join(out, "releases.json"), `${JSON.stringify(list(all, builds))}\n`);

	const files = readdirSync(out, { recursive: true }).filter((f) => statSync(join(out, f)).isFile()), big = files.filter((f) => statSync(join(out, f)).size > MAX_BYTES);
	if (big.length) throw new Fault(`more than 25 MiB: ${big.join(" ")}. Build with a smaller PIECE_KIB`);
	if (files.length > MAX_FILES) throw new Fault(`${files.length} files, and the host takes ${MAX_FILES}. Which old releases can go is a decision of the owner`);
	console.log(`deploy: ${v.commit ? `commit ${v.commit.slice(0, 12)}, ` : ""}build ${site.build}, release ${site.release.slice(0, 12)} (${release.title}); with ${releases.length} releases and ${builds.length} builds: ${files.length} files, ${(files.reduce((n, f) => n + statSync(join(out, f)).size, 0) / 1e6).toFixed(0)} MB`);
	if (v.check) return 0;
	if (v.stage) {
		if (!h.test) await fillSpare(h, out);
		// The page of the version that is up, with the content of the new one beside it.
		if (up) for (const f of ["index.html", "sw.js", ...up.shell.filter((s) => s !== "./" && !/^[pc]\//.test(s))]) writeFileSync(join(out, f), await h.bytes(f === "index.html" ? "./" : f) ?? (() => { throw new Fault(`the site that is up has no ${f}`); })());
		if (before) writeFileSync(join(out, "releases.json"), JSON.stringify(before));
	}
	// A deployment removes what it does not have, so nobody may have published since the list was read.
	const same = JSON.stringify([await h.json("site.json"), await h.json("releases.json")]) === JSON.stringify([up, before]);
	if (!same) throw new Fault("another version came up in the meantime. Start again");
	const said = h.wrangler(["deploy", ...(v.commit ? ["--message", `commit ${v.commit}${v.stage ? ", content only" : ""}`] : [])]).find((l) => l.type === "deploy");
	// `worker` is the commit of the Worker: main at the time of a publication, which can be later than the commit of the site.
	if (v.record) writeFileSync(v.record, `${JSON.stringify({ format: 1, run: v.run, commit: v.commit, build: site.build, release: site.release, worker: { commit: v.worker ?? run("git", ["rev-parse", "HEAD"], { cwd: here }).trim(), sha256: h.worker }, version: said?.version_id, date: new Date().toISOString() })}\n`);
	return 0;
}

main().then((code) => process.exit(code), (e) => {
	console.error(e instanceof Fault ? `deploy: ${e.message}` : e);
	process.exit(1);
});
