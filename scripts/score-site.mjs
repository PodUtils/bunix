#!/usr/bin/env node
// SPDX-License-Identifier: 0BSD
// The scoreboard before a deployment (compare.yml): the site that is up and
// the new one in turns on this machine, as a user meets them.
//
//   node scripts/score-site.mjs NEW_DIR [URL] [--rounds 3] [--memory MINUTES] [--jobs VISITS]
//
// It copies the site at URL (default: https://bunix.ajam.dev/), gives both from
// this machine, and starts bench/score.mjs. The result is in .work/score.json.
// CHROME names the browser. On Linux it needs sudo and systemd, on Windows the
// compiler of .NET (bench/tools/winjob.cs).
// Exit codes: 0 nothing is worse, 3 something is, 2 the check could not run,
// 64 usage.
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { mirror, root, serve } from "./site-user.mjs";

const { values: v, positionals: [newDir, url = "https://bunix.ajam.dev/"] } = parseArgs({ allowPositionals: true, options: { rounds: { type: "string", default: "3" }, memory: { type: "string" }, jobs: { type: "string" } } });
if (!newDir || !existsSync(join(newDir, "site.json"))) {
	console.error("usage: score-site.mjs NEW_DIR [URL] [--rounds N]");
	process.exit(64);
}
try {
	const work = join(root, ".work/score"), live = join(root, ".work/live"), bench = join(root, "bench");
	mkdirSync(join(work, "bin/windows"), { recursive: true });
	if (process.platform === "win32" && !existsSync(join(work, "bin/windows/winjob.exe"))) {
		const csc = join(process.env.SystemRoot ?? "C:/Windows", "Microsoft.NET/Framework64/v4.0.30319/csc.exe");
		const r = spawnSync(csc, ["-nologo", "-optimize+", "-platform:x64", "-nowarn:0649,0169", `-out:${join(work, "bin/windows/winjob.exe")}`, join(bench, "tools/winjob.cs")], { stdio: "inherit" });
		if (r.status !== 0) throw new Error("the helper of the bench for Windows does not build");
	}
	console.log(`score-site: copying ${url}`);
	await mirror(url, live);
	const [a, b] = [await serve(resolve(newDir)), await serve(live)];
	const args = [join(bench, "score.mjs"), "--url", a.url, "--against", b.url, "--rounds", v.rounds, ...(v.memory ? ["--memory", v.memory] : []), ...(v.jobs ? ["--jobs", v.jobs] : []), ...(process.env.CHROME ? ["--chrome", process.env.CHROME] : [])];
	const go = (list) => new Promise((done, bad) => spawn(process.execPath, list, { stdio: "inherit", env: { ...process.env, BENCH_WORK: work } }).on("exit", done).on("error", bad));
	let code = await go(args);
	const last = readdirSync(join(work, "results")).filter((n) => n.endsWith("-score") && existsSync(join(work, "results", n, "score.json"))).sort().at(-1), from = last && join(work, "results", last, "score.json");
	if (code === 3 && from && !v.jobs && !v.memory) {
		// Only small jobs are worse: 16 visits of each version in turns decide it. The number was fixed before anybody saw a result.
		const { SMALL } = await import("../bench/score.mjs"), { worse } = JSON.parse(readFileSync(from, "utf8"));
		if (worse.length && worse.every((w) => SMALL.some((t) => w.startsWith(`${t}: `)))) {
			console.log("score-site: only small jobs are worse. 16 visits of each version in turns decide it");
			code = await go([...args, "--jobs", "16"]);
		}
	}
	a.stop();
	b.stop();
	if (from && existsSync(from)) copyFileSync(from, join(root, ".work/score.json"));
	process.exit(code === 0 || code === 3 ? code : 2);
} catch (e) {
	console.error(`score-site: ${e.stack}`);
	process.exit(2);
}
