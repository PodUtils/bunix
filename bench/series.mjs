#!/usr/bin/env node
// SPDX-License-Identifier: 0BSD
// One command for a complete comparison, with one report:
//
//   node series.mjs compare  [--ours NAME,...]    work and unseen jobs, L4
//   node series.mjs stress   [--ours NAME,...]    the profile laptop-4gb
//   node series.mjs compiler [--ours NAME,...]    cc1 and its memory, L4
//   node series.mjs NAME --resume DIR             go on after a stop
//
// NAME is a directory with an SDK: $BENCH_WORK/dist/NAME (default: own). The
// base of all ratios is the npm unkernel. Each round is one process and one
// session, and the targets change their order from round to round. So a stop of
// the machine costs one round. After each round, report.md has all rounds.
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { LEAST_ROUNDS } from "./lib/stats.mjs";
import { load, report } from "./report.mjs";
import { WORK } from "./run.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
export const SERIES = {
	compare: { title: "our runtime against the npm unkernel: work, and jobs that no pack was made from", profile: "L4", checks: "boot,memory,work,unseen,used,firstjob", rounds: 7 },
	stress: { title: "a server under stress, not a laptop: slow CPUs and little commit", profile: "laptop-4gb", checks: "boot,memory,shell,work,used", jobs: "apt", rest: true, rounds: 6 },
	compiler: { title: "cc1 as a real program, and its memory", profile: "L4", checks: "memory,compiler,unseen,used", jobs: "c", rest: true, rounds: 6 },
};

/** The rounds that ended; a round that was cut off has no exit code. */
const ended = (s) => s.rounds.filter((r) => r.exit === 0 || r.exit === 2);

function save(dir, s) {
	const file = join(dir, "series.json");
	writeFileSync(`${file}.new`, `${JSON.stringify(s, null, 1)}\n`);
	renameSync(`${file}.new`, file);
	const good = ended(s);
	const records = load(good.map((r) => join(dir, r.dir)));
	let md = `# ${s.name}: ${s.title}\n\n${good.length} of ${s.wanted} rounds${s.rounds.length > good.length ? `; ${s.rounds.length - good.length} rounds were cut off or had a fault and do not count` : ""}. `;
	md += good.length < LEAST_ROUNDS ? `**No verdict: that needs ${LEAST_ROUNDS} rounds.**\n\n` : "\n\n";
	if (records.length) md += report(records, { base: s.targets[0], ...(s.native ? { natives: load([s.native]) } : {}) });
	writeFileSync(join(dir, "report.md"), md);
	return md;
}

/** One round in its own process. Its messages are in run.log. */
async function round(dir, s) {
	const number = s.rounds.length;
	const one = { dir: `round-${String(number + 1).padStart(2, "0")}`, started: new Date().toISOString() };
	mkdirSync(join(dir, one.dir), { recursive: true });
	const targets = ended(s).length % 2 ? s.targets.toReversed() : s.targets;
	const args = [join(HERE, "run.mjs"), "--profile", s.profile, "--targets", targets.join(), "--checks", s.checks, "--repeats", "1", "--max-extra", "0", "--out", join(dir, one.dir)];
	if (s.jobs) args.push("--jobs", s.jobs);
	if (s.rest) args.push("--rest");
	if (s.lock) args.push("--lock", s.lock);
	const log = openSync(join(dir, one.dir, "run.log"), "w");
	const child = spawn(process.execPath, args, { stdio: ["ignore", log, log] });
	const stop = (signal) => child.kill(signal);
	for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, stop);
	one.exit = await new Promise((done) => child.once("exit", (code, signal) => done(code ?? signal)));
	for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.off(signal, stop);
	closeSync(log);
	s.rounds.push(one);
	return one;
}

export async function main(argv) {
	const { values: o, positionals: [name] } = parseArgs({ args: argv, allowPositionals: true, options: {
		ours: { type: "string", default: "own" }, targets: { type: "string" }, rounds: { type: "string" }, profile: { type: "string" }, checks: { type: "string" }, jobs: { type: "string" },
		native: { type: "string" }, resume: { type: "string" }, lock: { type: "string" }, out: { type: "string" },
	} });
	const plan = SERIES[name];
	if (!plan) {
		console.error(`usage: node series.mjs ${Object.keys(SERIES).join("|")} [--ours NAME,...] [--targets BASE,B,...] [--rounds N] [--native DIR] [--resume DIR] [--out DIR]`);
		return 64;
	}
	const dir = resolve(o.resume ?? o.out ?? join(WORK, "results", `${new Date().toISOString().replace(/[:.]/g, "-")}-${name}`));
	let s;
	if (o.resume) {
		s = JSON.parse(readFileSync(join(dir, "series.json"), "utf8"));
		if (s.name !== name) throw new Error(`${dir} has the series ${s.name}`);
	} else {
		if (existsSync(join(dir, "series.json"))) throw new Error(`${dir} has a series: use --resume`);
		mkdirSync(dir, { recursive: true });
		s = { name, ...plan, ...(o.profile ? { profile: o.profile } : {}), ...(o.checks ? { checks: o.checks } : {}), ...(o.jobs ? { jobs: o.jobs } : {}), lock: o.lock, native: o.native && resolve(o.native), rounds: [] };
		s.targets = o.targets?.split(",") ?? ["unkernel-debianwork", ...o.ours.split(",").map((d) => `own-debianwork?dist=${d}`)];
		s.wanted = plan.rounds;
	}
	if (o.rounds) s.wanted = Number(o.rounds);
	save(dir, s);
	console.log(`${name}: ${s.targets.join(", ")}; results: ${dir}`);
	let faults = 0;
	while (ended(s).length < s.wanted) {
		const r = await round(dir, s);
		save(dir, s);
		console.log(`${new Date().toISOString().slice(11, 19)} ${r.dir}: exit ${r.exit}; ${ended(s).length} of ${s.wanted} rounds`);
		faults = r.exit === 0 || r.exit === 2 ? 0 : faults + 1;
		if (typeof r.exit === "string" || faults === 2) {
			console.error(`stopped. The last messages are in ${join(dir, r.dir, "run.log")}. Go on with: node series.mjs ${name} --resume ${dir}`);
			return 1;
		}
	}
	console.log(`report: ${join(dir, "report.md")}`);
	return ended(s).some((r) => r.exit === 2) ? 2 : 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
