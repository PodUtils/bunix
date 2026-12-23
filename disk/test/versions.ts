// SPDX-License-Identifier: 0BSD
// The program of an older commit and this one open the same disk in turn, as
// after an update of the page and after a way back. No sequence may be worse
// than to stay on the older program.
//
//   node disk/test/versions.ts --old COMMIT [--cases 300] [--first 1]
//
// The work is that of many.ts, on hosts that also refuse new names for some
// time. It runs three times for each seed: only the older program, only this
// one, and a random one of them for each session. It fails if this program
// alone fails, or if the turns fail for a seed with which the older program
// alone does not. The last one can also be a fault of the older program that
// needs other sessions: look at the case.

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { SegDisk } from "../src/disk.ts";
import { manyCase } from "./many.ts";

const { values: v } = parseArgs({ options: { old: { type: "string" }, cases: { type: "string", default: "300" }, first: { type: "string", default: "1" } } });
if (!v.old) throw new Error("which commit? --old COMMIT");
const root = join(import.meta.dirname, "../.."), dir = mkdtempSync(join(tmpdir(), "web-disk-old-")), t = performance.now();
try {
	const tar = execFileSync("git", ["-C", root, "archive", v.old, "disk/src", "disk/package.json"], { maxBuffer: 1 << 26 });
	execFileSync("tar", ["x", "-C", dir], { input: tar });
	const older = (await import(pathToFileURL(join(dir, "disk/src/disk.ts")).href) as { SegDisk: typeof SegDisk }).SegDisk;
	const ways = { older: [older], this: [SegDisk], turns: [older, SegDisk] }, failed = { older: 0, this: 0, turns: 0 }, only: number[] = [], crashes = { older: 0, this: 0, turns: 0 };
	for (let seed = Number(v.first), end = seed + Number(v.cases); seed < end; seed++) {
		const bad: string[] = [];
		for (const way of ["older", "this", "turns"] as const) {
			const r = await manyCase(seed, ways[way]);
			crashes[way] += r.crashes;
			if (!r.error) continue;
			failed[way]++;
			bad.push(way);
			console.log(`${way}: ${r.error.split("\n").slice(0, 3).join(" | ").slice(0, 400)}`);
		}
		if (bad.join() === "turns") only.push(seed);
	}
	console.log(JSON.stringify({ old: v.old, cases: Number(v.cases), crashes, failed, onlyInTurns: only, seconds: Math.round((performance.now() - t) / 1000) }));
	process.exitCode = failed.this || only.length ? 1 : 0;
} finally {
	rmSync(dir, { recursive: true, force: true });
}
process.exit();
