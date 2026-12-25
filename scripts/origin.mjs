#!/usr/bin/env node
// SPDX-License-Identifier: 0BSD
// Where was each binary made? A machine with a faulty kernel or a faulty
// memory gives a file with wrong bytes, and no test needs to see it. So a
// binary goes public only when a run at GitHub, on GitHub's own machines, made
// exactly these bytes.
//
//   node scripts/origin.mjs set NAME --repo podos --run RUN --artifact ARTIFACT
//        writes the origin of NAME into inputs.lock.json. It gets the artifact
//        and compares: NAME must be in it with the SHA-256 of the lock file.
//   node scripts/origin.mjs check RELEASE.json [--built build.json] [--site-run RUN | --names]
//        each part of this release has an origin, and GitHub says that the run
//        was there. publish-site.sh stops without it. --built: the site is from
//        tools/own-build; its started machine and its workers may come from
//        there, if the kernel of that machine is one that we know as good.
//        --site-run: the run of site.yml that made this site. The first
//        sites with a desktop do not name it at their part for the desktop,
//        which the same step makes from desktop/src. --names: only whether
//        each part names its origin, with no question to GitHub (site.yml).
//
// app/pack.ts writes the origins into the release: those of the lock file for
// the kernel, the images and the packs, and the run of site.yml for what it
// makes itself. It needs gh. Exit codes: 0 good, 1 not, 64 usage.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";

const LOCK = join(import.meta.dirname, "../inputs.lock.json"), ORIGIN = /^PodUtils\/(podos|bunix) run (\d+)$/;
const { values: v, positionals: [what, name] } = parseArgs({ allowPositionals: true, options: { repo: { type: "string" }, run: { type: "string" }, artifact: { type: "string" }, built: { type: "string" }, "site-run": { type: "string" }, names: { type: "boolean" } } });
/** Kernels of our own machines without the fault in the shared memory (24 December 2026). Others can be added when that is shown for them. */
const GOOD = /^6\.8\.0-\d+-aws$/;
const fail = (text) => { console.error(`origin: ${text}`); process.exit(1); };
function gh(...a) {
	const r = spawnSync("gh", a, { encoding: "utf8", maxBuffer: 2 ** 26 });
	if (r.status !== 0) fail(`gh ${a.slice(0, 2).join(" ")}: ${r.stderr.trim().slice(0, 200)}`);
	return r.stdout;
}
/** The run is of our repository and not of a fork, and each job that ended well ran on a machine of GitHub. */
function onGitHub(repo, run) {
	const [from, status] = gh("api", `repos/PodUtils/${repo}/actions/runs/${run}`, "--jq", "[.head_repository.full_name, .status] | @tsv").trim().split("\t");
	if (from !== `PodUtils/${repo}`) fail(`run ${run} is of ${from}`);
	const jobs = gh("api", "--paginate", `repos/PodUtils/${repo}/actions/runs/${run}/jobs?per_page=100`, "--jq", '.jobs[] | select(.conclusion == "success") | [.name, .runner_group_name] | @tsv').trim().split("\n").filter(Boolean).map((l) => l.split("\t"));
	const other = jobs.find(([, group]) => group !== "GitHub Actions");
	if (!jobs.length) fail(`run ${run} of ${repo} has no job that ended well (${status})`);
	if (other) fail(`run ${run} of ${repo}: the job ${other[0]} ran on a machine of the group ${other[1]}`);
	return jobs.length;
}

if (what === "set" && name && /^(podos|bunix)$/.test(v.repo ?? "") && /^\d+$/.test(v.run ?? "") && v.artifact) {
	const lock = JSON.parse(readFileSync(LOCK, "utf8")), f = lock.release.files[name];
	if (!f) fail(`inputs.lock.json has no ${name}`);
	onGitHub(v.repo, v.run);
	const dir = mkdtempSync(join(tmpdir(), "origin-"));
	process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
	gh("run", "download", v.run, "-R", `PodUtils/${v.repo}`, "-n", v.artifact, "-D", dir);
	const at = readdirSync(dir, { recursive: true }).map(String).find((n) => basename(n) === name);
	if (!at) fail(`the artifact ${v.artifact} of run ${v.run} has no ${name}`);
	const sum = createHash("sha256").update(readFileSync(join(dir, at))).digest("hex");
	if (sum !== f.sha256) fail(`${name} of run ${v.run} is ${sum}, and the lock file has ${f.sha256}`);
	f.origin = { repo: `PodUtils/${v.repo}`, run: Number(v.run), artifact: v.artifact };
	writeFileSync(LOCK, `${JSON.stringify(lock, null, "\t")}\n`);
	console.log(`origin: ${name} ${sum.slice(0, 12)} is from run ${v.run} of PodUtils/${v.repo}`);
} else if (what === "check" && name) {
	const { parts } = JSON.parse(readFileSync(name, "utf8")), runs = new Map(), bad = [];
	const built = v.built ? JSON.parse(readFileSync(v.built, "utf8")) : null;
	if (built && !GOOD.test(built.kernel)) fail(`the site was built with the kernel ${built.kernel}, and nobody has shown that it is a good one`);
	const siteRun = v["site-run"];
	if (siteRun !== undefined && (!/^\d+$/.test(siteRun) || gh("api", `repos/PodUtils/bunix/actions/runs/${siteRun}`, "--jq", ".path").trim() !== ".github/workflows/site.yml")) fail(`run ${siteRun} is no run of site.yml`);
	let ours = 0;
	for (const [digest, p] of Object.entries(parts)) {
		if (built && ["golden", "runtime", "desktop"].includes(p.role) && p.origin === `our own machine, commit ${built.commit}`) { ours++; continue; }
		if (p.role === "desktop" && !p.origin && !built && siteRun) p.origin = `PodUtils/bunix run ${siteRun}`;
		const [, repo, run] = ORIGIN.exec(p.origin ?? "") ?? [];
		if (!run) bad.push(`the ${p.role} ${digest.slice(0, 12)} has no proven origin${p.origin ? `: ${p.origin}` : ""}`);
		else runs.set(run, repo);
	}
	if (bad.length) fail(bad.join("\norigin: "));
	if (v.names) {
		console.log(`origin: ${Object.keys(parts).length} parts, each names its origin`);
		process.exit(0);
	}
	for (const [run, repo] of runs) onGitHub(repo, run);
	console.log(`origin: ${Object.keys(parts).length} parts, from machines of GitHub: ${[...runs].map(([run, repo]) => `${repo} ${run}`).join(", ")}${ours ? `; ${ours} from our own machine with the kernel ${built.kernel}` : ""}`);
} else {
	console.error("usage: origin.mjs set NAME --repo podos|bunix --run RUN --artifact ARTIFACT | check RELEASE.json");
	process.exit(64);
}
