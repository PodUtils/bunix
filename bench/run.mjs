#!/usr/bin/env node
// SPDX-License-Identifier: 0BSD
// Run the benchmark. See README.md.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { CHECKS, selectChecks } from "./checks/index.mjs";
import { findChrome } from "./lib/browser.mjs";
import { hostInfo, now, run, sha256 } from "./lib/host.mjs";
import { PROFILES } from "./lib/profiles.mjs";
import { runOnce } from "./lib/runner.mjs";
import { cleanUp, keepAway, loads, lockFile, programVersion, stopAll, waitQuiet } from "./lib/system.mjs";
import { report } from "./report.mjs";
import { makeTarget, parseSpec } from "./targets/index.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
export const WORK = process.env.BENCH_WORK ?? join(HERE, "../../.work/web-bench");

const USAGE = `usage: node run.mjs --targets A,B[,...] [options]
  --profile NAME         limits of the measured group: ${Object.keys(PROFILES).join(", ")} (default P0)
  --checks a,b           a part of: ${Object.keys(CHECKS).filter((k) => !CHECKS[k].hidden && !CHECKS[k].stub).join(", ")}
  --jobs a,b             only these jobs of the checks work and unseen
  --rest                 also measure the memory after 40 s without input
  --repeats N            good samples for each check and target (default 7)
  --max-extra N          more runs to replace discarded samples (default: as --repeats)
  --steal-max PERCENT    discard a sample above this steal time (default 1)
  --wait-quiet MINUTES   wait until the load is low for one minute; give up after MINUTES
  --load-limit X         "low" for --wait-quiet (default 1.5)
  --references FILE      the native outputs of a session on Linux (references.json); a host
                         without native targets needs it (default BENCH_REFERENCES)
  --chrome PATH          the browser (default BENCH_CHROME, then lib/system.mjs browsers())
  --lock FILE            lock around each run (default BENCH_LOCK, then $BENCH_WORK/bench.lock)
  --out DIR              results (default $BENCH_WORK/results/TIME-PROFILE)
Exit codes: 0 good, 1 fault of the harness, 2 a false output or a failed run, 64 usage.`;

const OPTIONS = {
	targets: { type: "string" }, profile: { type: "string", default: "P0" }, checks: { type: "string" }, jobs: { type: "string" }, rest: { type: "boolean" },
	repeats: { type: "string", default: "7" }, "max-extra": { type: "string" }, "steal-max": { type: "string", default: "1" },
	"wait-quiet": { type: "string" }, "load-limit": { type: "string", default: "1.5" },
	references: { type: "string" }, chrome: { type: "string" }, lock: { type: "string" }, out: { type: "string" }, help: { type: "boolean" },
};

async function gitState() {
	const git = (...a) => run("git", ["-C", HERE, ...a]).then((r) => r.stdout.trim(), () => null);
	// A host without the repository has only the hash of the sources.
	const files = readdirSync(HERE, { recursive: true }).map((f) => f.replaceAll("\\", "/")).filter((f) => /\.(mjs|html|cs)$/.test(f)).sort();
	const sources = sha256(files.map((f) => `${sha256(readFileSync(join(HERE, f)))}  ${f}\n`).join(""));
	return { commit: await git("rev-parse", "HEAD"), dirty: Boolean(await git("status", "--porcelain", "--", HERE)), sources };
}

/**
 * The outputs of the native system, one time for each distribution and amount
 * of work. Each sample of each target must have the same output.
 */
async function nativeOutputs(targets, names, env, log) {
	const references = {};
	const wanted = names.filter((n) => CHECKS[n].reference);
	if (!wanted.length) return references;
	for (const key of new Set(targets.map((t) => `${t.distro}?work=${t.spec.work}`))) {
		const system = targets.some((t) => t.spec.system === "fake") ? "fake" : "native";
		log(`the outputs of ${system}-${key}`);
		const target = makeTarget(`${system}-${key}`, env);
		await target.identify?.();
		const r = await runOnce(target, wanted, { profile: env.profile, jobs: env.jobs, stealMax: Infinity, reference: true, references, log: () => {} });
		const bad = r.error ?? r.samples.find((s) => s.failed)?.failed;
		if (bad) throw new Error(`the native outputs: ${bad}`);
	}
	return references;
}

/** The tools disk of each distribution: the programs and inputs of the checks. */
const inputsOf = (targets) => Object.fromEntries(targets.filter((t) => t.spec.system !== "fake").map((t) => [t.distro, readFileSync(join(WORK, `images/tools-${t.distro}.ext4.sha256`), "utf8").trim()]));

/** The outputs of another host are good only for the same tools disk. */
function readReferences(file, targets) {
	const { inputs, outputs } = JSON.parse(readFileSync(file, "utf8"));
	for (const [distro, hash] of Object.entries(inputsOf(targets))) if (inputs[distro] !== hash) throw new Error(`${file} is for another tools disk of ${distro}`);
	return outputs;
}

/** The samples that count: not false and not discarded. */
const good = (s) => !s.failed && !s.discarded;

export async function session(options, log) {
	try {
		return await measure(options, log);
	} finally {
		await cleanUp();
	}
}

async function measure(options, log = console.error) {
	const o = { ...Object.fromEntries(Object.entries(OPTIONS).map(([k, v]) => [k, v.default])), ...options };
	const profile = PROFILES[o.profile];
	if (!profile) throw new Error(`unknown profile ${o.profile}`);
	const names = selectChecks(o.checks);
	const stub = names.find((n) => CHECKS[n].stub);
	if (stub) throw new Error(`the check ${stub} is a stub. Method: ${CHECKS[stub].method}`);
	if ((profile.slow || profile.cpuRate || profile.commitMax) && process.platform !== "win32") throw new Error(`the profile ${o.profile} needs Windows`);
	const repeats = Number(o.repeats);
	const maxExtra = Number(o["max-extra"] ?? repeats);
	const texts = o.targets.split(",");
	if (new Set(texts).size !== texts.length) throw new Error("two targets have the same name; add ?as=NAME to one");
	const systems = new Set(texts.map((t) => parseSpec(t).system));
	const real = !systems.has("fake");
	if (profile.slowDisk && real && !process.env.BENCH_SLOW_DIR) throw new Error(`the profile ${o.profile} needs slowdisk.sh run`);

	const started = new Date().toISOString();
	const out = o.out ?? join(WORK, "results", `${started.replace(/[:.]/g, "-")}-${o.profile}`);
	mkdirSync(out, { recursive: true });
	const chrome = systems.has("unkernel") || systems.has("own") ? findChrome(o.chrome) : null;
	const env = {
		work: WORK, profile, chrome, log, jobs: o.jobs?.split(","),
		chromeVersion: chrome && (await programVersion(chrome)),
		runDir: join(profile.slowDisk && real ? process.env.BENCH_SLOW_DIR : WORK, "run"),
	};
	// The harness and its web server do not use the CPUs of the measured group.
	if (profile.cpus && real) await keepAway(profile.cpus);
	const targets = texts.map((t) => makeTarget(t, env));
	for (const t of targets) {
		await t.identify?.();
		await t.prepare?.();
	}

	let quiet = null;
	if (o["wait-quiet"]) {
		log(`wait for a load below ${o["load-limit"]}`);
		quiet = await waitQuiet(Number(o["load-limit"]), Number(o["wait-quiet"]));
		log(quiet ? "the host is quiet" : "the host did not become quiet: the results are marked as noisy");
	}

	const lock = o.lock ?? process.env.BENCH_LOCK ?? join(WORK, "bench.lock");
	const common = {
		schema: 1, session: started, profile: o.profile, limits: profile, quiet, repeats, stealMax: Number(o["steal-max"]),
		harness: await gitState(), host: hostInfo(), chrome: env.chromeVersion,
	};
	const locked = async (f) => {
		const held = await lockFile(lock);
		try {
			return await f(held.waitedMs);
		} finally {
			await held.release();
		}
	};
	const given = o.references ?? (real ? process.env.BENCH_REFERENCES : undefined);
	const references = given ? readReferences(given, targets) : await locked(() => nativeOutputs(targets, names, env, log));
	writeFileSync(join(out, "references.json"), `${JSON.stringify({ inputs: inputsOf(targets), outputs: references }, null, 1)}\n`);

	const records = [];
	const one = async (target, checks, round, lockWaitMs) => {
		log(`round ${round + 1}, ${target.spec.name}`);
		const loadBefore = loads();
		const result = await runOnce(target, checks, { profile, rest: o.rest, jobs: o.jobs?.split(","), stealMax: common.stealMax / 100, references, log });
		const record = { ...common, target: { ...target.spec, ids: target.ids }, round, order: records.length, ...result, lockWaitMs, loadBefore, loadAfter: loads() };
		const file = join(out, `${String(records.length).padStart(3, "0")}-${target.spec.name.replace(/[^a-z0-9.=-]+/gi, "_")}.json`);
		writeFileSync(file, `${JSON.stringify(record, null, 1)}\n`);
		records.push(record);
	};

	// ABBA: each target runs first as often as last, so a slow drift of the
	// host does not favour one of them. One lock covers a round, so the runs that
	// the report compares are neighbours in time.
	for (let round = 0; round < repeats; round++)
		await locked(async (waited) => {
			for (const t of round % 2 ? [...targets].reverse() : targets) await one(t, names, round, waited);
		});

	// Replace the discarded samples with new runs of the same group of checks.
	// A run that failed is not repeated: a failure is a result.
	for (let extra = 0; extra < maxExtra; extra++) {
		const todo = [];
		for (const t of extra % 2 ? [...targets].reverse() : targets) {
			const mine = records.filter((r) => r.target.name === t.spec.name).flatMap((r) => r.samples);
			const short = new Set(mine.filter((s) => s.discarded && mine.filter((x) => x.id === s.id && good(x)).length < repeats).map((s) => s.group));
			const again = names.filter((n) => short.has(n));
			if (again.length) todo.push([t, again]);
		}
		if (!todo.length) break;
		await locked(async (waited) => {
			for (const [t, again] of todo) await one(t, again, repeats + extra, waited);
		});
	}
	return { out, records };
}

/** P1 and P2 run below slowdisk.sh, which removes the devices in each case. */
async function belowSlowDisk(profile) {
	if (process.platform !== "linux") throw new Error("P1 and P2 need Linux: they have a slow disk and a memory limit");
	const swap = profile.swapMax === "0" ? "0" : "4G";
	const child = spawn(join(HERE, "slowdisk.sh"), ["run", "--swap", swap, "--", process.execPath, ...process.argv.slice(1)], { stdio: "inherit", env: { ...process.env, BENCH_WORK: WORK } });
	for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => child.kill(s));
	return new Promise((done) => child.once("exit", (code) => done(code ?? 1)));
}

async function main() {
	const { values: o } = parseArgs({ options: OPTIONS });
	if (o.help || !o.targets) {
		console.error(USAGE);
		return o.help ? 0 : 64;
	}
	if (PROFILES[o.profile]?.slowDisk && !process.env.BENCH_SLOW_DIR) return belowSlowDisk(PROFILES[o.profile]);
	// A signal stops the measured group too.
	for (const s of ["SIGINT", "SIGTERM", "SIGHUP"])
		process.once(s, async () => {
			await stopAll();
			await cleanUp().catch(() => {});
			process.exit(1);
		});
	const t0 = now();
	const { out, records } = await session(o);
	const failed = records.flatMap((r) => r.samples).filter((s) => s.failed).length;
	const errors = records.filter((r) => r.error).length;
	const text = report(records);
	writeFileSync(join(out, "report.md"), text);
	console.log(text);
	console.error(`${records.length} runs in ${((now() - t0) / 60_000).toFixed(1)} min, ${failed} false outputs, ${errors} runs with an error\nresults: ${out}`);
	return failed || errors ? 2 : 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main();
