// SPDX-License-Identifier: 0BSD
// Does the simulator find faults? This puts one fault at a time into a copy
// of the sources and runs test/sim.ts on it, and the unit tests if that finds
// nothing. Each fault must make one of them fail.
//
//   node disk/test/plant.ts [--cases N] [--jobs N] [NAME...]

import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

/** Name, file, the correct text, the fault. */
const FAULTS: [string, string, string, string][] = [
	["a flush does not reach the medium", "log.ts", "			this.segs.get(s)!.flush();\n", ""],
	["a file is clean before its flush is complete", "log.ts", "		return this.#lost ??= ", "		return "],
	["a flush on the other thread completes too early", "log.ts", "			waits.push(wait);", ""],
	["a flush does not write the buffer", "log.ts", "	flushLogLater(): Promise<unknown> | null {\n		this.drain(this.log);", "	flushLogLater(): Promise<unknown> | null {"],
	["the older checkpoint goes before the newer one is durable", "keeper.ts", "		this.files.ckpts[this.ckpt.slot]!.flush();\n", ""],
	["a segment is emptied although the older checkpoint needs it", "keeper.ts", "segs.deadAt[i]! >= this.ckpt.id", "false"],
	["the copies are not durable before the checkpoint", "keeper.ts", "		s.flushCold();\n", "		s.drain(s.cold);\n"],
	["names are not made durable", "segments.ts", "		await this.be.syncNames();\n", ""],
	["recovery accepts each epoch", "recover.ts", "if (r.epoch !== epoch && ", "if (false && "],
	["recovery accepts records with a bad checksum", "recover.ts", "if (!checkRecord(c, p, r, s.seed)) break;", ""],
	["writes during a wait for space are lost", "disk.ts", "			wait = this.#try(step, touch);", "			wait = null;"],
];

const { values: v, positionals } = parseArgs({ allowPositionals: true, options: { cases: { type: "string", default: "1000" }, jobs: { type: "string", default: "2" } } });
const root = join(import.meta.dirname, "..");
let missed = 0;
for (const [name, file, from, to] of FAULTS) {
	if (positionals.length && !positionals.includes(name)) continue;
	const dir = mkdtempSync(join(tmpdir(), "web-disk-plant-"));
	try {
		for (const d of ["src", "test", "package.json"]) cpSync(join(root, d), join(dir, d), { recursive: true });
		const p = join(dir, "src", file), text = readFileSync(p, "utf8");
		if (text.split(from).length !== 2) throw new Error(`${name}: the text is not in ${file} exactly once`);
		writeFileSync(p, text.replace(from, () => to));
		const r = spawnSync(process.execPath, [join(dir, "test/sim.ts"), "--cases", v.cases, "--jobs", v.jobs], { encoding: "utf8" });
		const total = /"failed":(\d+)/.exec(r.stdout)?.[1];
		let how = total ? `${total} of ${v.cases} cases fail` : "the simulator stopped with an error";
		if (total === "0") {
			const units = spawnSync(process.execPath, ["--test", join(dir, "test/recovery.test.ts"), join(dir, "test/space.test.ts")], { encoding: "utf8" });
			how = units.status ? `unit test: ${/^✖ (.*) \(/m.exec(units.stdout)?.[1]}` : "";
		}
		if (!how) missed++;
		console.log(`${how ? "found" : "NOT FOUND"}: ${name} ${how && `(${how})`}`);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
process.exitCode = missed ? 1 : 0;
