#!/usr/bin/env node
// SPDX-License-Identifier: 0BSD
// Publish a packed site at https://bunix.ajam.dev: a Cloudflare Worker with
// static files (wrangler.jsonc). A person runs it on a PC that wrangler knows.
// No credential of Cloudflare is in GitHub.
//
//   gh run download RUN -R PodUtils/bunix -n site -D DIR     the artifact of site.yml
//   node deploy/deploy.mjs DIR/site.tar [--check]
//
// It unpacks the site into deploy/site, names the relay file in config.json,
// labels the page as a test version, and checks what the host can take. With
// --check it stops there. Else it publishes with wrangler, and opens the
// public address (scripts/live-test.mjs) when CHROME is set. A host drops the
// files that are not in deploy/site: --keep DIR adds the content (c/) of an
// earlier deployment, because each machine stays with its release. Exit codes: 0 done, 1 a step failed,
// 64 usage.

import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

/** What Cloudflare takes: 25 MiB for one file, 20,000 files on the free plan. */
const MAX_BYTES = 25 * 1048576, MAX_FILES = 20_000;
const here = import.meta.dirname, root = join(here, ".."), out = join(here, "site"), args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); return i >= 0 && !!args.splice(i, 1); };
const check = flag("--check"), k = args.indexOf("--keep"), keep = k >= 0 ? args.splice(k, 2)[1] : null;
const fail = (text) => { console.error(`deploy: ${text}`); process.exit(1); };
const run = (cmd, a, o = {}) => { const r = spawnSync(cmd, a, { stdio: "inherit", ...o }); if (r.status !== 0) fail(`${cmd} ${a[0]}: ${r.error?.message ?? `exit ${r.status}`}`); };
if (args.length !== 1 || !existsSync(args[0])) {
	console.error("usage: deploy.mjs SITE.tar [--keep OLD_SITE] [--check]");
	process.exit(64);
}
rmSync(out, { recursive: true, force: true });
mkdirSync(out);
// Relative names, because tar takes C: for the name of a host.
run("tar", ["-xf", "-", "-C", "site"], { cwd: here, stdio: ["pipe", "inherit", "inherit"], input: readFileSync(resolve(args[0])), maxBuffer: 1 << 30 });
if (keep) cpSync(join(keep, "c"), join(out, "c"), { recursive: true, force: false });
writeFileSync(join(out, "config.json"), '{ "relayFile": "relay.json" }\n');
rmSync(join(out, "relay.json"), { force: true });
run(process.execPath, [join(root, "scripts/label-testing.mjs"), join(out, "index.html")]);

const files = readdirSync(out, { recursive: true }).filter((f) => statSync(join(out, f)).isFile()), big = files.filter((f) => statSync(join(out, f)).size > MAX_BYTES);
if (big.length) fail(`more than 25 MiB: ${big.join(" ")}. Build with a smaller PIECE_KIB`);
if (files.length > MAX_FILES) fail(`${files.length} files, and the host takes ${MAX_FILES}`);
const site = JSON.parse(readFileSync(join(out, "site.json"), "utf8"));
console.log(`deploy: build ${site.build}, ${files.length} files, ${(files.reduce((n, f) => n + statSync(join(out, f)).size, 0) / 1e6).toFixed(0)} MB`);
if (check) process.exit(0);
run("npx", ["--yes", "wrangler@4.177.0", "deploy"], { cwd: here, shell: process.platform === "win32" });
if (process.env.CHROME) run(process.execPath, [join(root, "scripts/live-test.mjs"), "https://bunix.ajam.dev/", process.env.CHROME]);
