// SPDX-License-Identifier: 0BSD
// Do the tests of the storage choices find faults? One fault at a time goes
// into a copy of the sources, and the named unit tests must fail (plant.ts
// does the same for the log).
//
//   node disk/test/plant-storage.ts [--part 1/3] [TEXT...]     TEXT: a part of a name

import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

/** Test file, name, source file, the correct text, the fault. */
const FAULTS: [string, string, string, string, string][] = [
	["limit", "a file can grow past the limit", "limit.ts", "if (more > 0 && this.#used + more > this.bytes)", "if (more > 1e6 && this.#used + more > this.bytes)"],
	["limit", "a write inside a file counts as growth", "limit.ts", "if (end <= this.#size.get(id)!) return f.write(buf, o);", "if (this.#used > this.bytes) throw full(this.bytes);"],
	["limit", "the room has no reserve in it", "limit.ts", "(limit - fixed) * full * (1 - SPARE)", "limit"],
	["limit", "a removed directory still counts", "limit.ts", "for (const f of [...this.#size.keys()]) if (f.startsWith(`${name}/`)) this.#drop(f);", ""],
	["limit", "the collector joins clusters on a full host", "collect.ts", "if (join && n > 1 && !hot)", "if (n > 1 && !hot)"],
	["layer", "a bit is set before its data", "layer.ts", "const wait = before.length ? Promise.allSettled(before).then(run) : run();", "this.#cut.range(first, end);\n		this.#writeBits();\n		const wait = before.length ? Promise.allSettled(before).then(run) : run();"],
	["layer", "a flush leaves the bits out", "layer.ts", "const wait = this.#writeBits();\n		return wait ? wait.then(() => this.top.flush()) : this.top.flush();", "return this.top.flush();"],
	["layer", "a flush does not wait for older bits", "layer.ts", "this.#busy.size ? Promise.all(this.#busy) : null", "null"],
	["layer", "a discard sets no bit", "layer.ts", "return this.#change(first, end, () => this.top.discard(off, len, true));", "return this.top.discard(off, len, true);"],
	["layer", "a save forgets the changes that are on their way", "layer.ts", "for (const { first, end } of this.#running) this.#since.range(first, end);", ""],
	["layer", "a change during a save is noted at its end", "layer.ts", "		this.#since?.range(first, end);\n		const done = () => {\n", "		const done = () => {\n			this.#since?.range(first, end);\n"],
	["layer", "changes during a save have bits only for the old file", "layer.ts", "			this.#all = true;\n", ""],
	["layer", "the next file is not noted before it is in its place", "layer.ts", "			await this.#setHead({ next: id });\n", ""],
	["layer", "the data goes before the bits after a save", "layer.ts", "		// The bits first: without a bit, nobody looks at the data.\n		await this.flush();\n", "		this.#cut.dirty.clear();\n"],
	["layer", "any file is accepted", "layer.ts", "if (base.id !== old && base.id !== next) throw", "if (false) throw"],
	["layer", "writes of the same block have no order", "layer.ts", "before.length ? Promise.allSettled(before).then(run) : run()", "run()"],
	["layer", "after a step that failed, the bits are for the old file only", "layer.ts", "			if (!this.#head.next) this.#all = false;\n", "			this.#all = false;\n"],
	["layer", "the space goes back while a read looks for it", "layer.ts", "		await Promise.all(this.#reading);\n", ""],
	["layer", "an export and a save run at the same time", "layer.ts", "if (this.#saving || this.#head.next) throw", "if (this.#head.next) throw"],
	["layer", "an open accepts any file", "layer.ts", "if (base.id !== d.#head.base && base.id !== d.#head.next) throw", "if (false) throw"],
	["layer", "a record is not checked", "pack-file.ts", "|| !checkRecord(k, p, r, this.#seed)) throw damaged(`the data", ") throw damaged(`the data"],
	["layer", "an old program opens the changes alone", "layer.ts", "segment: spec.segment, refuse: LAYER,", "segment: spec.segment,"],
	["folder-copy", "an update does not make the checkpoint durable", "folder-copy.ts", "		d.keeper.secure();\n", ""],
	["folder-copy", "the collector can empty segments during an update", "folder-copy.ts", "	const made: string[] = []", "	f.end();\n	const made: string[] = []"],
	["folder-copy", "a step back of the disk is not seen", "disk.ts", "if (heads.length === 2 && !fallback && h.line) s.line = h.line;", "s.line = h.line;"],
	["folder-copy", "a segment that was emptied is the same as before", "segments.ts", "			this.used[s] = this.total[s] = this.deadAt[s] = 0;\n			this.born[s] = this.nextCkpt;\n", "			this.used[s] = this.total[s] = this.deadAt[s] = 0;\n			this.born[s] = 1;\n"],
	["folder-copy", "files that are reused are not read", "folder-copy.ts", "if (time === null || known?.get(p.file) !== time || await dir.size(p.file) !== p.bytes) {", "if (await dir.size(p.file) !== p.bytes) {"],
	["folder-copy", "the new files are not read back", "folder-copy.ts", "for (const p of partsOf(next)) if (!await isGood(p)) throw damaged(`${p.file} did not come to the drive`);", ""],
	["folder-copy", "what was read stays known after an error", "folder-copy.ts", "		known?.clear();\n", ""],
	["folder-copy", "the newest whole state is replaced", "folder-copy.ts", "slots.find((s) => s !== stays && !s.index) ?? slots.find((s) => s !== stays)!", "slots.find((s) => s === stays) ?? slots[0]!"],
	["folder-copy", "a quick update replaces the state that the drive has", "folder-copy.ts", "if (stays && !await isNew(dir, stays)) break;", "if (stays) break;"],
	["folder-copy", "the files of the older state are removed", "folder-copy.ts", "(await copiesIn(dir)).flatMap(", "(await copiesIn(dir)).slice(0, 1).flatMap("],
	["folder-copy", "a late clean-up removes files of another writer", "folder-copy.ts", "=== mark && Number(m[3]) < seq && !names.has(file)", "=== mark && !names.has(file)"],
	["folder-copy", "the copy of another disk is replaced without a question", "folder-copy.ts", "if (x.disk.id !== o.replace && x.disk.id !== mine?.replaced) throw", "if (false) throw"],
	["folder-copy", "an index of somebody else is free space", "folder-copy.ts", "if (!text.startsWith(FIRST)) throw", "if (false) throw"],
	["folder-copy", "a file is not compared with its hash", "folder-copy.ts", "if (await chain.end() !== hash) throw damaged(file);", ""],
	["folder-copy", "a restore is not durable", "folder-copy.ts", "		await be.syncNames();\n", ""],
];

const { values: v, positionals } = parseArgs({ allowPositionals: true, options: { part: { type: "string", default: "1/1" } } });
const root = join(import.meta.dirname, ".."), [part, parts] = v.part.split("/").map(Number) as [number, number];
const run = (dir: string, test: string) => {
	const r = spawnSync(process.execPath, ["--test", "--test-force-exit", "--test-timeout=600000", join(dir, `test/${test}.test.ts`)], { encoding: "utf8", env: { ...process.env, SEEDS: process.env.SEEDS ?? "12" } });
	const names = new Set([...r.stdout.matchAll(/^✖ (.*) \(/gm)].map((m) => m[1]!));
	return r.status && !names.size ? ["the tests stopped with an error"] : [...names];
};

let missed = 0;
for (const t of new Set(FAULTS.filter((f) => !positionals.length || positionals.some((p) => f[1].includes(p))).map(([t]) => t))) {
	const failed = run(root, t);
	if (failed.length) throw new Error(`the correct sources fail: ${failed.join("; ")}`);
}
for (const [i, [test, name, file, from, to]] of FAULTS.entries()) {
	if (i % parts !== part - 1 || positionals.length && !positionals.some((p) => name.includes(p))) continue;
	const dir = mkdtempSync(join(tmpdir(), "web-disk-plant-"));
	try {
		for (const d of ["src", "test", "package.json"]) cpSync(join(root, d), join(dir, d), { recursive: true });
		const p = join(dir, "src", file), text = readFileSync(p, "utf8");
		if (text.split(from).length !== 2) throw new Error(`${name}: the text is not in ${file} exactly once`);
		writeFileSync(p, text.replace(from, () => to));
		const failed = run(dir, test);
		if (!failed.length) missed++;
		console.log(failed.length ? `found: ${name} (${failed.length} tests: ${failed[0]})` : `NOT FOUND: ${name}`);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
process.exitCode = missed ? 1 : 0;
