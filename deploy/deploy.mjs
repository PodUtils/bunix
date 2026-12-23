#!/usr/bin/env node
// SPDX-License-Identifier: 0BSD
// Publish a packed site at https://bunix.ajam.dev: a Cloudflare Worker with
// static files (wrangler.jsonc). scripts/publish-site.sh calls this on a PC
// that wrangler knows. No credential of Cloudflare is in GitHub.
//
//   node deploy/deploy.mjs SITE.tar [--commit SHA] [--check] [--fresh]
//
//   --check   unpack and check, and publish nothing
//   --fresh   drop the content of earlier releases from the host
//
// It unpacks the site into deploy/site and compares each file of the release
// with its hash. It names the relay file in config.json, labels the page as a
// test version, scans for private names, and checks the limits of the host.
// A machine stays with its release, and a deployment removes each file that
// it does not have: so deploy/kept collects the content (c/) of all releases.
// Exit codes: 0 done, 1 a step failed, 64 usage.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

/** What Cloudflare takes: 25 MiB for one file, 20,000 files on the free plan. */
const MAX_BYTES = 25 * 1048576, MAX_FILES = 20_000;
const here = import.meta.dirname, root = join(here, ".."), out = join(here, "site"), kept = join(here, "kept");
const fail = (text) => { console.error(`deploy: ${text}`); process.exit(1); };
const run = (cmd, a, o = {}) => { const r = spawnSync(cmd, a, { stdio: "inherit", ...o }); if (r.status !== 0) fail(`${cmd} ${a[0]}: ${r.error?.message ?? `exit ${r.status}`}`); };
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const { values: v, positionals } = parseArgs({ allowPositionals: true, options: { commit: { type: "string" }, check: { type: "boolean" }, fresh: { type: "boolean" } } });
if (positionals.length !== 1 || !existsSync(positionals[0])) {
	console.error("usage: deploy.mjs SITE.tar [--commit SHA] [--check] [--fresh]");
	process.exit(64);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out);
// From the input, because tar takes C: in a name for a host.
run("tar", ["-xf", "-", "-C", "site"], { cwd: here, stdio: ["pipe", "inherit", "inherit"], input: readFileSync(resolve(positionals[0])), maxBuffer: 1 << 30 });

// --- the release against its hashes ----------------------------------------------

const site = JSON.parse(readFileSync(join(out, "site.json"), "utf8")), text = readFileSync(join(out, "c", site.release, "release.json"));
if (sha256(text) !== site.release) fail("release.json does not have the hash that site.json names");
const release = JSON.parse(text);
for (const [digest, p] of Object.entries(release.parts)) {
	const files = p.files.map((f) => readFileSync(join(out, "c", digest, f)));
	// A part of one file or of pieces has the hash of all its bytes; a part of several files has the hash of the list of their hashes (app/pack.ts).
	const whole = createHash("sha256");
	for (const b of files) whole.update(b);
	const list = sha256(p.files.map((f, i) => `${sha256(files[i])}  ${f}\n`).sort().join(""));
	if (whole.digest("hex") !== digest && list !== digest) fail(`the ${p.role} ${digest.slice(0, 12)} is not the content of its files`);
	if (files.reduce((n, b) => n + b.length, 0) !== p.bytes) fail(`the ${p.role} ${digest.slice(0, 12)} has another size`);
}
const lock = JSON.parse(readFileSync(join(root, "inputs.lock.json"), "utf8")).release.files, first = release.systems[release.system];
if (first.kernel !== lock["unkernel.wasm"].sha256) console.log("deploy: note: the kernel is not the one of inputs.lock.json in this checkout");
for (const d of new Set(readdirSync(join(out, "c")))) if (d !== site.release && !release.parts[d]) fail(`c/${d} is in no release`);

// --- what the public site has beside the build ---------------------------------------

writeFileSync(join(out, "config.json"), '{ "relayFile": "relay.json" }\n');
rmSync(join(out, "relay.json"), { force: true });
run(process.execPath, [join(root, "scripts/label-testing.mjs"), join(out, "index.html")]);
run(process.platform === "win32" ? "python" : "python3", ["-I", join(root, "scripts/private-names.py"), "--files", out]);
if (v.fresh) rmSync(kept, { recursive: true, force: true });
cpSync(join(out, "c"), join(kept, "c"), { recursive: true });
cpSync(join(kept, "c"), join(out, "c"), { recursive: true, force: false });

const files = readdirSync(out, { recursive: true }).filter((f) => statSync(join(out, f)).isFile()), big = files.filter((f) => statSync(join(out, f)).size > MAX_BYTES);
if (big.length) fail(`more than 25 MiB: ${big.join(" ")}. Build with a smaller PIECE_KIB`);
if (files.length > MAX_FILES) fail(`${files.length} files, and the host takes ${MAX_FILES}: --fresh drops the old releases`);
console.log(`deploy: ${v.commit ? `commit ${v.commit.slice(0, 12)}, ` : ""}build ${site.build}, release ${site.release.slice(0, 12)} (${release.title}), ${files.length} files, ${(files.reduce((n, f) => n + statSync(join(out, f)).size, 0) / 1e6).toFixed(0)} MB`);
if (!v.check) run("npx", ["--yes", "wrangler@4.177.0", "deploy", ...(v.commit ? ["--message", `commit ${v.commit}`] : [])], { cwd: here, shell: process.platform === "win32" });
