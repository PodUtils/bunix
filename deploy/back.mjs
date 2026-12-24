#!/usr/bin/env node
// SPDX-License-Identifier: 0BSD
// The quick half of the way back: Cloudflare gives an earlier version again,
// its Worker and its files together, in some seconds. scripts/publish-site.sh
// --back calls this, and then brings the same version again from the store,
// with the content of all newer releases beside it: a machine that was made
// with a newer release needs that, and the old version does not have it.
//
//   node deploy/back.mjs RECORD.json --since FILE [--test ADDRESS]
//
// RECORD.json is site-RUN.json of the store. FILE gets what is up now
// (site.json and releases.json), for deploy.mjs --since.
// Exit codes: 0 the old version is up, 1 not, 64 usage.
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { Fault } from "./content.mjs";
import { host } from "./host.mjs";

const { values: v, positionals } = parseArgs({ allowPositionals: true, options: { since: { type: "string" }, test: { type: "string" } } });
if (positionals.length !== 1 || !v.since) {
	console.error("usage: back.mjs RECORD.json --since FILE [--test ADDRESS]");
	process.exit(64);
}
try {
	const h = host({ test: v.test }), to = JSON.parse(readFileSync(positionals[0], "utf8")), began = Date.now();
	writeFileSync(v.since, JSON.stringify({ site: await h.json("site.json"), releases: await h.json("releases.json") }));
	if (!/^[0-9a-f-]{36}$/.test(to.version ?? "")) throw new Fault("the store does not know the version of the host for this run");
	h.wrangler(["rollback", to.version, "--yes", "--message", `back to run ${to.run}`]);
	for (const end = Date.now() + 120_000; (await h.json("site.json"))?.build !== to.build; await new Promise((done) => setTimeout(done, 1000))) if (Date.now() > end) throw new Fault(`the build ${to.build} is not up after 2 minutes`);
	console.log(`back: ${h.url} gives the build ${to.build} again, ${((Date.now() - began) / 1000).toFixed(0)} s after the start`);
} catch (e) {
	if (!(e instanceof Fault)) throw e;
	console.error(`back: ${e.message}`);
	process.exit(1);
}
