// SPDX-License-Identifier: 0BSD
// T7 and T8: the trace of record-trace.ts on a disk in a real Chromium: time,
// time of each flush, bytes to the medium, memory, and space after a delete.
//
//   CHROME=... UNKERNEL=... node disk/bench/replay.ts TRACE
//     [--disk seglog,seglog-sync,seglog-worker,opfs] [--runs 3] [--delay READ,WRITE,FLUSH] [--most N] [--dir DIR]
//
// seglog-sync never uses the worker for flushes, seglog-worker always, and
// seglog only when the medium is slow; opfs is the
// OpfsDisk of unkernel. The disks run in turn, each with a new profile.
// --delay puts the profile on a device with these delays in ms (Linux, sudo).
// It makes a run very long: --most takes only the first N requests of each phase.

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Chrome } from "../test/browser/chrome.ts";
import { part, serve } from "../test/browser/server.ts";
import { Recorder, clean } from "../test/power/device.ts";
import type { PhaseResult } from "./replay-worker.ts";
import type { Trace } from "./record-trace.ts";

const { values: v, positionals: [trace] } = parseArgs({ allowPositionals: true, options: {
	disk: { type: "string", default: "seglog,opfs" }, runs: { type: "string", default: "3" }, delay: { type: "string" }, dir: { type: "string" }, most: { type: "string", default: "0" }, json: { type: "boolean" },
} });
if (!trace) throw new Error("which trace?");
const meta = JSON.parse(readFileSync(`${trace}.json`, "utf8")) as Trace;

type Phase = PhaseResult & { written: number; memory: number; info?: Record<string, number> };
interface Result {
	disk: string;
	phases: Phase[];
	usage: number;
	files: number;
	info?: Record<string, number>;
}

let chrome: Chrome | null = null, result: Result, finish: (e?: Error) => void, before = 0;

/** Files under a directory, with their space on the medium. */
function* files(dir: string): Generator<{ path: string; bytes: number }> {
	for (const e of readdirSync(dir, { withFileTypes: true, recursive: true })) {
		if (!e.isFile()) continue;
		const path = join(e.parentPath, e.name);
		try {
			yield { path, bytes: statSync(path).blocks * 512 };
		} catch {}
	}
}

/** The space of all files of OPFS: the root of the origin and the buckets. */
function used(profile: string): number {
	let n = 0;
	for (const top of ["File System", "WebStorage"]) {
		const dir = join(profile, "Default", top);
		if (existsSync(dir)) for (const f of files(dir)) n += f.bytes;
	}
	return n;
}

const { server, origin } = await serve(async (path, query, body) => {
	if (path === "trace") return meta;
	if (path === "data") return part(`${trace}.bin`, Number(query.get("at")), Number(query.get("n")));
	if (path === "phase") {
		const u = await chrome!.usage();
		result.phases.push({ ...JSON.parse(body.toString()), written: u.written - before, memory: u.memory });
		before = u.written;
	} else if (path === "cold") {
		// The files of the disk leave the cache of the host; nothing else on the host does.
		execFileSync("sync", ["-f", chrome!.profile]);
		for (const f of files(chrome!.profile)) if (f.bytes > 65536) execFileSync("dd", [`if=${f.path}`, "iflag=nocache", "count=0", "status=none"]);
	} else if (path === "idle") {
		const { usage, info } = JSON.parse(body.toString());
		Object.assign(result, { usage, info, files: used(chrome!.profile) });
	} else if (path === "done") finish();
	else finish(new Error(`${path}: ${body.toString()}`));
	return null;
});

const root = v.dir ?? mkdtempSync(join(tmpdir(), "web-disk-bench-")), results: Result[] = [];
let slow: Recorder | null = null;
try {
	for (let run = 0; run < Number(v.runs); run++) for (const disk of v.disk.split(",")) {
		let profile = join(root, "profile");
		if (v.delay) {
			clean(root);
			slow = new Recorder(root, `delay-${process.pid}`, 6 * 2 ** 30);
			slow.start("defaults", v.delay.split(",").map(Number));
			profile = join(slow.mountPoint, "profile");
		}
		rmSync(profile, { recursive: true, force: true });
		result = { disk, phases: [], usage: 0, files: 0 };
		before = 0;
		const done = new Promise<void>((ok, fail) => { finish = (e) => (e ? fail(e) : ok()); });
		chrome = new Chrome(profile, `${origin}/page?worker=bench/replay-worker.ts&disk=${disk}&most=${v.most}`);
		try {
			await done;
		} finally {
			await chrome.kill();
			rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
			slow?.end();
			slow = null;
		}
		results.push(result);
	}
} finally {
	server.close();
	server.closeAllConnections();
	if (!v.dir) rmSync(root, { recursive: true, force: true });
}

if (v.json) console.log(JSON.stringify(results));
const median = (list: number[]) => list.sort((a, b) => a - b)[list.length >> 1]!;
for (const disk of v.disk.split(",")) {
	const mine = results.filter((r) => r.disk === disk);
	console.log(`\n${disk} (median of ${mine.length}; ms, MiB)`);
	console.table(mine[0]!.phases.map((p, i) => {
		const m = (f: (p: Phase) => number) => Math.round(median(mine.map((r) => f(r.phases[i]!))) * 10) / 10;
		return {
			phase: p.name, ms: m((x) => x.ms), "blocked ms": m((x) => x.blockedMs), "longest stop": m((x) => x.stopMax), requests: p.requests, MiB: m((x) => x.mib),
			flushes: p.flushes, "flush p50": m((x) => x.flushP50), p99: m((x) => x.flushP99), max: m((x) => x.flushMax),
			"to medium": m((x) => x.written / 1048576), memory: m((x) => x.memory / 1048576),
		};
	}));
	const m = (f: (r: Result) => number) => (median(mine.map(f)) / 1048576).toFixed(1);
	console.log(`after the delete and 6 s: usage ${m((r) => r.usage)} MiB, space of the files ${m((r) => r.files)} MiB`, mine[0]!.info ?? "");
}
