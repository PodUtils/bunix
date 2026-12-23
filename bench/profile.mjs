// SPDX-License-Identifier: 0BSD
// Where the time of a build goes: which program of the build of zlib (the job
// "build" of the set "work") takes how much time.
//
//   node profile.mjs TARGET [--profile L4] [--save FILE]
//
// TARGET has the distribution debianwork. The first build runs as it is, the
// second one with a wrapper around each program (tools/profile/). The
// difference of the two is the cost of the wrapper. One run is no baseline:
// use it to find the program that takes the time, not to prove a gain.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { PROFILES } from "./lib/profiles.mjs";
import { browsers, cleanUp, guard, lockFile, programVersion } from "./lib/system.mjs";
import { makeTarget, parseSpec } from "./targets/index.mjs";

/** The program names without the CPU type and the version. */
function short(program) {
	const name = program.replace(/^(x86_64|aarch64)-linux-gnu-/, "").replace(/-\d+$/, "");
	return { dash: "sh", "ld.bfd": "ld" }[name] ?? name;
}

/**
 * The time of each program without its children. At each moment the time
 * belongs to the innermost programs that run; more than one share it.
 */
export function selfTimes(log) {
	const rows = log.trim().split("\n").map((l) => l.split(" ")).filter((f) => f.length >= 6);
	const marks = rows.filter((f) => f[0].startsWith("@")).map((f) => ({ at: Number(f.at(-5)), name: f.slice(0, -5).join(" ").slice(1) }));
	const runs = rows.filter((f) => !f[0].startsWith("@")).map((f) => ({ name: short(f[0]), from: Number(f[1]), to: Number(f[2]), file: f[5] })).sort((a, b) => a.from - b.from);
	const inside = (a, b) => a !== b && a.from >= b.from && a.to <= b.to && a.to - a.from < b.to - b.from;
	const points = [...new Set([...runs.flatMap((r) => [r.from, r.to]), ...marks.map((m) => m.at)])].sort((a, b) => a - b);
	const programs = {};
	const phases = Object.fromEntries(marks.slice(0, -1).map((m, i) => [m.name, marks[i + 1].at - m.at]));
	let active = [];
	let next = 0;
	for (let i = 0; i + 1 < points.length; i++) {
		const [from, to] = [points[i], points[i + 1]];
		while (next < runs.length && runs[next].from <= from) active.push(runs[next++]);
		active = active.filter((r) => r.to > from);
		if (from < marks[0].at || from >= marks.at(-1).at) continue;
		const leaves = active.filter((r) => !active.some((s) => inside(s, r)));
		for (const name of leaves.length ? leaves.map((r) => r.name) : ["(the script)"]) {
			programs[name] ??= { seconds: 0, runs: 0 };
			programs[name].seconds += (to - from) / Math.max(1, leaves.length);
		}
	}
	for (const r of runs) if (programs[r.name]) programs[r.name].runs++;
	return { phases, programs, slowest: runs.filter((r) => r.name === "cc1").sort((a, b) => b.to - b.from - a.to + a.from).slice(0, 6) };
}

function print(target, stdout) {
	const [head, log] = stdout.split("LOG\n");
	const { phases, programs, slowest } = selfTimes(log);
	const total = Object.values(programs).reduce((a, p) => a + p.seconds, 0);
	console.log(`${target}: ${head.trim().split("\n").map((l) => `${l} s`).join(", ")}`);
	console.log(`phases: ${Object.entries(phases).map(([n, s]) => `${n} ${s.toFixed(2)} s`).join(", ")}\n`);
	console.log("| program | runs | seconds, without its children | share | ms for each run |\n| --- | --- | --- | --- | --- |");
	for (const [name, p] of Object.entries(programs).sort((a, b) => b[1].seconds - a[1].seconds))
		if (p.seconds / total > 0.0005) console.log(`| ${name} | ${p.runs} | ${p.seconds.toFixed(2)} | ${((100 * p.seconds) / total).toFixed(1)}% | ${((1000 * p.seconds) / Math.max(1, p.runs)).toFixed(1)} |`);
	console.log(`\nslowest runs of cc1: ${slowest.map((r) => `${r.file} ${(r.to - r.from).toFixed(2)} s`).join(", ")}`);
}

async function main() {
	const { values, positionals } = parseArgs({ allowPositionals: true, options: { profile: { type: "string", default: "L4" }, save: { type: "string" } } });
	const [text] = positionals;
	if (!text || parseSpec(text).distro !== "debianwork") {
		console.error("usage: node profile.mjs SYSTEM-debianwork [--profile L4] [--save FILE]");
		return 64;
	}
	const work = process.env.BENCH_WORK;
	if (!work) throw new Error("set BENCH_WORK");
	const chrome = process.env.BENCH_CHROME ?? browsers()[0];
	const env = { work, profile: PROFILES[values.profile], chrome, chromeVersion: chrome && (await programVersion(chrome)), log: console.error, runDir: join(work, "run") };
	const target = makeTarget(text, env);
	await guard();
	const lock = await lockFile(process.env.BENCH_LOCK ?? join(work, "bench.lock"));
	try {
		await target.identify?.();
		await target.prepare?.();
		await target.openPrepared?.();
		await target.boot();
		for (const f of ["wrap.c", "profile.sh"]) {
			const data = readFileSync(fileURLToPath(new URL(`tools/profile/${f}`, import.meta.url)), "utf8").replaceAll("\r\n", "\n");
			await target.exec(`echo ${Buffer.from(data).toString("base64")} | base64 -d >/tmp/${f}`);
		}
		const r = await target.exec("bash /tmp/profile.sh", 1_800_000);
		if (r.exit !== 0 || !r.stdout.includes("LOG\n")) throw new Error(`profile.sh: exit ${r.exit}\n${r.stdout.slice(-1000)}\n${r.stderr.slice(-1000)}`);
		if (values.save) writeFileSync(values.save, r.stdout);
		print(text, r.stdout);
	} finally {
		await target.close?.();
		await lock.release();
		await cleanUp();
	}
	return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(await main());
