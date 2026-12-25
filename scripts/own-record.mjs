// SPDX-License-Identifier: 0BSD
// Is the record of tools/own-gate, with the run in Edge, good for this site?
// publish-site.sh asks before a publication without compare.yml.
//
//   node scripts/own-record.mjs gate.json SITE_DIR EDGE_DIR COMMIT
//
// look/SEEN beside gate.json says who looked at the pictures of the gate.
// COMMIT is the one that built the site. The record can be for a later commit,
// if no file of the site differs between the two and both are in origin/main.
// Exit codes: 0 good, 1 not, 64 usage.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** What must have passed on our own machine, and in Edge. */
const STEPS = ["parts", "setup", "typing", "close", "look", "desktop", "programs", "added", "single", "olduser", "later", "silent", "copies", "speed", "score"], EDGE = { "the scoreboard": "scripts/score-site.mjs app/dist", "the keys from the first moment": "app/test/typing.ts", "setup": "app/test/setup.ts" };
/** The files that make the site. A test is none of them: a later commit with a better test can do a step again for the same site. */
const SITE = ["app", ":(exclude)app/test", "design", ":(exclude)design/demo", ":(exclude)design/test", "desktop", "disk", "mem", "net", "sdk", "scripts/label-testing.mjs", "inputs.lock.json", "package-lock.json"];
const [record, site, edge, built] = process.argv.slice(2);
if (existsSync(join(site ?? "", "site.json"))) {
	const { release } = JSON.parse(readFileSync(join(site, "site.json"), "utf8")), { parts } = JSON.parse(readFileSync(join(site, "c", release, "release.json"), "utf8"));
	if (Object.values(parts).some((p) => p.role === "layer")) EDGE["the desktop"] = "app/test/desktop.ts";
}
if (!built || !existsSync(record)) {
	console.error("usage: own-record.mjs gate.json SITE_DIR EDGE_DIR COMMIT");
	process.exit(64);
}
const bad = [], git = (...a) => spawnSync("git", a, { encoding: "utf8" });
const gate = JSON.parse(readFileSync(record, "utf8")), hash = spawnSync(process.execPath, [join(import.meta.dirname, "../tools/site-hash.mjs"), site], { encoding: "utf8" }).stdout.trim();
/** The commit is in main, and it has the same files for the site. */
const same = (c, who) => {
	if (git("merge-base", "--is-ancestor", c, "origin/main").status !== 0) bad.push(`${who}: commit ${c} is not in main`);
	else if (git("diff", "--quiet", built, c, "--", ...SITE).status !== 0) bad.push(`${who}: commit ${c.slice(0, 7)} has other files of the site than ${built.slice(0, 7)}`);
};
if (gate.site !== hash) bad.push(`the record is for the site ${gate.site}, and this one is ${hash}`);
for (const c of new Set([gate.commit, ...gate.steps.map((s) => s.commit ?? gate.commit)])) same(c, "our own machine");
for (const s of STEPS) {
	const r = gate.steps.find((x) => x.step === s);
	if (r?.code !== 0) bad.push(`our own machine: ${s}: ${r ? `exit ${r.code}` : "was not done"}`);
}
// A test does not see all that a person sees.
const seen = join(dirname(record), "look/SEEN");
if (!existsSync(seen) || !readFileSync(seen, "utf8").trim()) bad.push(`nobody looked at the pictures in ${dirname(seen)}. Look at the first page and the steps of setup, and write into SEEN who did it, and what is on them`);
const runs = readdirSync(edge, { recursive: true }).map((f) => join(edge, String(f))).filter((f) => basename(f) === "result.json").map((f) => JSON.parse(readFileSync(f, "utf8")));
if (!runs.length) bad.push("Edge: there is no result");
for (const r of runs) {
	same(r.commit, "Edge");
	if (r.site && r.site !== hash) bad.push(`Edge: it had the site ${r.site}`);
	for (const s of r.steps) if (s.code !== 0) bad.push(`Edge: exit ${s.code}: ${s.step}`);
}
for (const [name, step] of Object.entries(EDGE)) if (!runs.some((r) => r.steps.some((s) => s.step.includes(step)))) bad.push(`Edge: ${name} was not done`);
for (const b of bad) console.error(`own-record: ${b}`);
if (!bad.length) console.log(`own-record: good: ${gate.steps.map((s) => s.step).join(", ")} on ${gate.machine} (${gate.began} to ${gate.ended}); Edge ${runs[0].edge}: ${runs.flatMap((r) => r.steps).length} steps`);
process.exit(bad.length ? 1 : 0);
