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
import { lockFile } from "./lib/system.mjs";
import { load, report } from "./report.mjs";
import { WORK } from "./run.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
export const SERIES = {
	compare: { title: "our runtime against the npm unkernel: work, and jobs that no pack was made from", profile: "L4", checks: "boot,memory,work,unseen,used,firstjob", rounds: 7 },
	stress: { title: "a server under stress, not a laptop: slow CPUs and little commit", profile: "laptop-4gb", checks: "boot,memory,shell,work,used", jobs: "apt", rest: true, rounds: 6 },
	compiler: { title: "cc1 as a real program, and its memory", profile: "L4", checks: "boot,memory,compiler,unseen,used", jobs: "c", rounds: 6 },
};

/** A round can wait for hours while others have the machine, but not for ever. */
const LIMIT_MS = 12 * 3600_000;

/** The rounds that ended; a round that was cut off has no exit code. */
const ended = (s) => s.rounds.filter((r) => r.exit === 0 || r.exit === 2);

/** A stop of the machine leaves the old file or the new one. */
function replace(file, text) {
	writeFileSync(`${file}.new`, text, { flush: true });
	renameSync(`${file}.new`, file);
}
const checkpoint = (dir, s) => replace(join(dir, "series.json"), `${JSON.stringify(s, null, 1)}\n`);

/** One name must be one build in all rounds. The answer names the fault, or it is undefined. */
function otherBuild(dir, s) {
	const builds = new Map();
	for (const r of ended(s))
		for (const { target } of load([join(dir, r.dir)])) {
			const ids = JSON.stringify(target.ids);
			if ((builds.get(target.name) ?? ids) !== ids) return `${r.dir}: ${target.name} is another build than before. Put the old SDK back, or start a new series.`;
			builds.set(target.name, ids);
		}
}

function save(dir, s) {
	checkpoint(dir, s);
	const good = ended(s);
	const faulty = good.filter((r) => r.exit === 2).length;
	const records = load(good.map((r) => join(dir, r.dir)));
	let md = `# ${s.name}: ${s.title}\n\n${good.length} of ${s.wanted} rounds${s.rounds.length > good.length ? `; ${s.rounds.length - good.length} rounds were cut off or had a fault and do not count` : ""}. `;
	if (faulty) md += `${faulty} of them had a false output or a failed run (see the end); such a row has fewer pairs than rounds. `;
	md += good.length < LEAST_ROUNDS ? `**No verdict: that needs ${LEAST_ROUNDS} rounds.**\n\n` : "\n\n";
	if (records.length) md += report(records, { base: s.targets[0], ...(s.native ? { natives: load([s.native]) } : {}) });
	replace(join(dir, "report.md"), md);
}

/** One round in its own process. Its messages are in run.log. */
async function round(dir, s) {
	// The round is in series.json before it starts, and it never uses the
	// directory of another one: files of a round that was cut off stay apart.
	let number = s.rounds.length + 1;
	const name = () => `round-${String(number).padStart(2, "0")}`;
	while (existsSync(join(dir, name()))) number++;
	const one = { dir: name(), started: new Date().toISOString() };
	mkdirSync(join(dir, one.dir));
	s.rounds.push(one);
	checkpoint(dir, s);
	const targets = ended(s).length % 2 ? s.targets.toReversed() : s.targets;
	const args = [join(HERE, "run.mjs"), "--profile", s.profile, "--targets", targets.join(), "--checks", s.checks, "--repeats", "1", "--max-extra", "0", "--out", join(dir, one.dir)];
	if (s.jobs) args.push("--jobs", s.jobs);
	if (s.rest) args.push("--rest");
	if (s.lock) args.push("--lock", s.lock);
	const log = openSync(join(dir, one.dir, "run.log"), "w");
	const child = spawn(process.execPath, args, { stdio: ["ignore", log, log] });
	// A signal goes to the round, and the series ends with it. On Windows the
	// round gets it at the same time and ends with a number, so keep the reason.
	let why;
	const stop = (reason) => {
		why ??= reason;
		child.kill(reason === "time limit" ? "SIGTERM" : reason);
	};
	const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
	for (const signal of signals) process.on(signal, stop);
	const limit = setTimeout(() => stop("time limit"), LIMIT_MS);
	const code = await new Promise((done) => {
		child.once("exit", (number, signal) => done(number ?? signal));
		child.once("error", (e) => done(e.message));
	});
	clearTimeout(limit);
	for (const signal of signals) process.off(signal, stop);
	closeSync(log);
	one.exit = why ?? code;
	return one;
}

export async function main(argv) {
	const { values: o, positionals: [name] } = parseArgs({ args: argv, allowPositionals: true, options: {
		ours: { type: "string" }, targets: { type: "string" }, rounds: { type: "string" }, profile: { type: "string" }, checks: { type: "string" }, jobs: { type: "string" },
		native: { type: "string" }, resume: { type: "string" }, lock: { type: "string" }, out: { type: "string" },
	} });
	const plan = SERIES[name];
	if (!plan) {
		console.error(`usage: node series.mjs ${Object.keys(SERIES).join("|")} [--ours NAME,...] [--targets BASE,B,...] [--rounds N] [--native DIR] [--resume DIR] [--out DIR]`);
		return 64;
	}
	const dir = resolve(o.resume ?? o.out ?? join(WORK, "results", `${new Date().toISOString().replace(/[:.]/g, "-")}-${name}`));
	const other = Object.keys(o).filter((k) => !["resume", "rounds", "lock"].includes(k));
	if (o.resume && other.length) throw new Error(`--resume takes the options of the series. Leave out: ${other.map((k) => `--${k}`).join(" ")}`);
	if (o.rounds && !(Number.isInteger(Number(o.rounds)) && Number(o.rounds) > 0)) throw new Error("--rounds needs a number");
	if (!o.resume && existsSync(join(dir, "series.json"))) throw new Error(`${dir} has a series: use --resume`);
	mkdirSync(dir, { recursive: true });
	// Two programs must not write one series.
	const writer = await lockFile(join(dir, "series.lock"));
	try {
		return await all(dir, name, plan, o);
	} finally {
		await writer.release();
	}
}

async function all(dir, name, plan, o) {
	let s;
	if (o.resume) {
		s = JSON.parse(readFileSync(join(dir, "series.json"), "utf8"));
		if (s.name !== name) throw new Error(`${dir} has the series ${s.name}`);
		if (o.lock) s.lock = o.lock;
	} else {
		s = { name, ...plan, ...(o.profile ? { profile: o.profile } : {}), ...(o.checks ? { checks: o.checks } : {}), ...(o.jobs ? { jobs: o.jobs } : {}), lock: o.lock, native: o.native && resolve(o.native), rounds: [] };
		s.targets = o.targets?.split(",") ?? ["unkernel-debianwork", ...(o.ours ?? "own").split(",").map((d) => `own-debianwork?dist=${d}`)];
		s.wanted = plan.rounds;
	}
	if (o.rounds) s.wanted = Number(o.rounds);
	save(dir, s);
	console.log(`${name}: ${s.targets.join(", ")}; results: ${dir}`);
	let faults = 0;
	while (ended(s).length < s.wanted) {
		const r = await round(dir, s);
		const bad = otherBuild(dir, s);
		if (bad) {
			Object.assign(r, { ended: r.exit, exit: "another build" });
			save(dir, s);
			console.error(`stopped. ${bad} The earlier rounds are good.`);
			return 1;
		}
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
