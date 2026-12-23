// SPDX-License-Identifier: 0BSD
// Does the simulator find faults? This puts one fault at a time into a copy
// of the sources and runs test/sim.ts on it, and the unit tests if that finds
// nothing. Each fault must make one of them fail. The last ones are faults
// that no crash shows: the rules for newer programs and for copies.
//
//   node disk/test/plant.ts [--cases N] [--jobs N] [--part 1/3] [NAME...]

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
	["a segment is emptied although the older checkpoint needs it", "keeper.ts", "segs.deadAt[i] && segs.deadAt[i]! < this.ckpt.id", "segs.deadAt[i]"],
	["the copies are not durable before the checkpoint", "keeper.ts", "		s.flushCold();\n", "		s.drain(s.cold);\n"],
	["names are not made durable", "segments.ts", "		await this.be.syncNames();\n", ""],
	["recovery accepts each epoch", "recover.ts", "if (r.epoch !== epoch && ", "if (false && "],
	["recovery accepts records with a bad checksum", "recover.ts", "if (!checkRecord(c, p, r, s.seed)) break;\n		const size", "const size"],
	["a start does not make the end of the log durable", "recover.ts", "	if (end.records || tail) await s.flushLogLater();\n", ""],
	["writes during a wait for space are lost", "disk.ts", "			wait = this.#try(step, touch);", "			wait = null;"],
	["the version is read before the newest slot is selected", "slots.ts", "		const n = dv.getUint32(24, true)", "		if (dv.getUint32(12, true) !== VERSION) continue;\n		const n = dv.getUint32(24, true)"],
	["a change of the superblock is in one slot only", "slots.ts", "	for (let i = 0; i < 2; i++) {\n		next =", "	for (let i = 0; i < 1; i++) {\n		next ="],
	["a checkpoint of a newer program is skipped", "disk.ts", "				mustKnow(`checkpoint ${h.id} of ${this.name}`, h.version, h.refuse);\n", "				if (h.version !== 1 || h.refuse) continue;\n"],
	["a record of a newer program is the end of the log", "recover.ts", "			throw new UnsupportedDiskError(`the record", "			break;\n			throw new UnsupportedDiskError(`the record"],
	["the log is cut before all of it is read", "recover.ts", "	for (;;) {\n		const { p, n } = scan.view(at)", "	file.flush();\n	for (;;) {\n		const { p, n } = scan.view(at)"],
	["an export does not seal the disk", "moment.ts", "const point = d.seal(),", "const point = d.point,"],
	["an export does not hold its segments", "moment.ts", "		k.holds++;\n", "		k.holds += 0;\n		queueMicrotask(() => { k.holds++; setTimeout(() => { k.holds--; k.holds = Math.max(0, k.holds); }, 0); });\n"],
	["changes of the same block have no order", "disk.ts", "before ? Promise.allSettled(before).then(change) : change()", "change()"],
	["a larger disk is the same as before", "disk.ts", "s.writeSuper({ size, gen: nextGen(s.super.gen),", "s.writeSuper({ size,"],
	["an image can have bytes after its end", "pack.ts", "if ((await this.take(1)).length) throw", "if (false) throw"],
	["the old disk goes before the new one is current", "home.ts", "				cur.set(dir);\n", "				if (cur.dir) await home.removeDir(cur.dir);\n				cur.set(dir);\n"],
	["an import is current before it is complete", "home.ts", "			await importDisk(d, stream, {", "			await Current.open(home, name, { waitMs: 0 }).then((c) => { c.set(dir); c.close(); }, () => {});\n			await importDisk(d, stream, {"],
	["an import waits for space", "disk.ts", "if (isFull(e) && !this.#filling)", "if (isFull(e))"],
	["an export on a full host gives up at once", "keeper.ts", "				if (isFull(e) && !last) return false;\n", ""],
	["the collector joins clusters on a full host", "collect.ts", "if (join && n > 1", "if (n > 1"],
	["a write takes the space of the collector", "disk.ts", "			if (this.#keeper!.making) return this.#keeper!.makeSpace();\n", ""],
	["a damaged segment stops the writes on a full host", "keeper.ts", "				if (errorName(e) === \"CorruptDiskError\") {\n					// The", "				if (false) {\n					// The"],
	["an old disk stays because a worker ends now", "home.ts", "errorName(e) !== \"DiskInUseError\" || i === 40", "true"],
	["an old state stays because the newest checkpoint is not durable", "keeper.ts", "			else this.secure();\n", ""],
	["a start does not repair the slots", "slots.ts", "	if (found.both) return found;\n", "	if (found.slot) return found;\n"],
	["a start does not flush the slots of the superblock", "disk.ts", "settleSuper(c, c.buffers[2]!, d.#superFile, found)", "(found.both ? found.slot : settleSuper(c, c.buffers[2]!, d.#superFile, found))"],
	["a start does not flush the slots before it repairs them", "slots.ts", "	f.flush();\n	if (found.both) return found;\n", "	if (found.both) return f.flush(), found;\n"],
	["a change goes over the only good slot of the superblock", "log.ts", "(s) => { this.super = s; });", "() => {}).seq && (this.super = { ...this.super, ...change, seq: this.super.seq + 2 });"],
	["a switch goes over a slot whose other one is only in the cache", "home.ts", "		this.#file.flush();\n		this.#both = false;", "		this.#both = false;"],
	["the length changes while the flush worker closes the file", "opfs.ts", "if (!this.#there) return this.#leaving;", "if (!this.#there) return null;"],
	["a full host at the flush of the second slot stops a start", "slots.ts", "(slot.seq & 1) * SLOT);\n		f.flush();\n	} catch (e) {\n		if (!isFull(e)) throw e;\n		return found;\n	}", "(slot.seq & 1) * SLOT);\n	} catch (e) {\n		if (!isFull(e)) throw e;\n		return found;\n	}\n	f.flush();"],
	["a full host does not take the names, and the start fails", "recover.ts", "		if (!isFull(e)) throw e;\n		for (let i = h.names", "		throw e;\n		for (let i = h.names"],
	["the guest waits for the name of a checkpoint file", "keeper.ts", "return !this.newFiles && this.store", "return this.store"],
	["a start leaves a record behind the end of the log", "recover.ts", "if (end.records || tail) await", "if (end.records) await"],
	["a stop leaves files of the pool open", "disk.ts", "		await k?.store.segs.settled();\n", ""],
	["a start needs a new checkpoint file at once", "disk.ts", "if (!there || !isFull(e)) throw e;", "throw e;"],
	["a copy removes files of the user", "folder-copy.ts", "(seg-\\d+-\\d+-\\d+-\\d+|ckpt-\\d+)", "(seg|ckpt)-[0-9a-z-]+"],
	["a short raw image is a disk", "image.ts", "if (at !== all) throw", "if (false) throw"],
	["a switch that is done gives an error", "home.ts", "cur.clean(old)).catch(() => {});", "cur.clean(old));"],
	["a start removes an import that still runs", "home.ts", "await notOpen(this.#home, d).then(() => removeDir(this.#home, d, () => this.#ended)).catch(failed);", "await removeDir(this.#home, d, () => this.#ended).catch(failed);"],
	["an export reads a later base", "layer.ts", "if (of && of.id !== this.#base.id) return", "if (false) return"],
	["the old file comes back during a save", "layer.ts", "this.#all && !this.#saving && (", "this.#all && ("],
	["a layer has no end", "layer.ts", "off + len <= this.size)) throw", "true)) throw"],
	["two saves at the same time", "layer.ts", "if (this.#saving) throw", "if (this.#since) throw"],
	["a failed export holds the garbage for ever", "moment.ts", "			k.holds--;\n			throw e;", "			throw e;"],
	["a checkpoint goes to a file whose name is not durable", "disk.ts", ".newFiles = newFiles && !named;", ".newFiles = false;"],
	["each start of an old disk makes the names durable again", "recover.ts", "			segs.confirmed = true;\n", ""],
	["a save after one that stopped at its end", "layer.ts", "if (this.#unsure) throw", "if (false) throw"],
	["the pool uses files that are not there", "segments.ts", " || this.absent.has(s))) s++;", ")) s++;"],
	["a format with an error leaves a segment open", "disk.ts", "			segs.close();\n			throw e;\n		}\n		s.setHead(", "			throw e;\n		}\n		s.setHead("],
	["a switch does not look at the disk that is already current", "home.ts", "waitMs, knows: LAYER });\n		try {\n			if (d.super", "waitMs, knows: LAYER }).catch((e) => { if (cur.dir !== dir) throw e; return { super: {}, close() {} } as unknown as SegDisk; });\n		try {\n			if (d.super"],
	["a start waits for the header of a layer on a full host", "layer.ts", "await Promise.race([d.#first, stalled]);", "await d.#first;"],
	["a checkpoint forgets which names are perhaps not durable", "ckpt.ts", "segs.absent.has(i) ? UNSURE : 0", "0"],
	["a start trusts the names of a checkpoint of the first program", "recover.ts", "newFiles || !h.names) {", "newFiles) {"],
	["a checkpoint counts segments whose names are perhaps not durable", "ckpt.ts", "segs.absent.has(slots - 1)) slots--;", "false) slots--;"],
	["a second save forgets which file is there", "layer.ts", "await this.#setHead({ base: this.#base.id, next: id });", "await this.#setHead({ next: id });"],
	["a format goes over the only good slot of the superblock", "disk.ts", "found.state === \"ok\" ? found.slot.seq : 0", "0"],
	["a switch does not look at the header of a layer", "home.ts", "			if (d.super.refuse & LAYER) await headOf(d);\n", ""],
	["a small change of a layer does not wait for the changes before it", "layer.ts", "(x) => x.first < end && first < x.end)", "() => false)"],
	["after a save with an error, the bits are only right for one of the files", "layer.ts", "this.#all = this.#head.next !== null;", "this.#all = false;"],
	["a file does not come back while the header waits", "layer.ts", "if (base.id !== this.#base.id && !(", "if (base.id !== this.#head.base && !("],
	["the keeper does not hear that the names are durable", "segments.ts", "		this.onNames();\n", ""],
	["a write of a layer waits for a read of a different block", "layer.ts", "(x) => x.first < end && first < x.end)", "() => true)"],
	["a change does not wait for the header of a layer", "layer.ts", "if (this.#first) before.push(this.#first);", ""],
	["a layer looks at its header after the cleaning", "layer.ts", "check: async (d) => { await headOf(d); }, ", ""],
	["a start removes a directory that one slot can name", "home.ts", "if (!old.length || !this.#both) ", "if (!old.length) "],
	["a full host waits for a checkpoint before it empties what is ready", "keeper.ts", "			if (!ready.length) await this.checkpoint();", "			if (ready.length < dead.length) await this.checkpoint();"],
	["a checkpoint does not know that the log goes on", "keeper.ts", "			if (room === true) return step();", "			if (room === true) return null, await null, step();"],
	["a file read has bytes that only the buffer has", "read.ts", "if (h.seg === seg) n = Math.min(n, h.base - at);", "if (false) n = 0;"],
	["a close leaves the reserve open", "keeper.ts", "			again.close();\n", ""],
	["the housekeeping waits for a flush worker that is gone", "flusher.ts", "		if (this.#dead) return Promise.resolve();\n", ""],
	["a file opens before the flush worker closed it", "opfs.ts", "			await closing.get(name);\n", ""],
	["a discard of a layer is not a change", "layer.ts", "this.top.discard(off, len, true)", "this.top.discard(off, len)"],
	["a drop takes an import that goes on", "home.ts", "		if ([\"NotFoundError\", \"NoDiskError\"].includes(errorName(e))) return;\n", "		if (errorName(e) === \"NoDiskError\") await removeDir(home, dir);\n		if ([\"NotFoundError\", \"NoDiskError\"].includes(errorName(e))) return;\n"],
	["a start does not repair the slots of the reference", "home.ts", "			cur.secure();\n			try {", "			try {"],
	["the new disk goes away after an error of the reference", "home.ts", "		this.#ref = { ...this.#ref, dir };\n", ""],
	["a switch leaves the mark of an import", "home.ts", "				d.store.writeSuper({ staged: false });\n", ""],
	["the lock ends before the removal", "home.ts", "if (this.#cleaning) this.#cleaning.finally(() => this.#file.close());\n		else this.#file.close();", "this.#file.close();"],
	["a switch goes over a disk that it cannot read", "home.ts", "if (![\"CorruptDiskError\", \"NoDiskError\"].includes(errorName(e))) throw e;", "if (errorName(e) === \"UnsupportedDiskError\") throw e;"],
	["a request behind the end of the disk", "disk.ts", "off + len <= this.size", "true"],
	["records of all images have the same seed", "pack.ts", "new DataView(head.buffer, head.byteOffset).getUint32(8, true);", "head.length * 0;"],
	["a full host copies before it empties", "keeper.ts", "!this.holds && this.collector.dead().length ? [] : this.collector.pick(ONE)", "this.collector.pick(ONE)"],
	["two copies of the same files have the same generations", "super.ts", "crypto.getRandomValues(new Uint32Array(1))[0]! % RANDOM", "0"],
	["a copy has the id of its parent", "disk.ts", "id: newId(), machine: f.machine", "id: f.parent?.id ?? newId(), machine: f.machine"],
];

const { values: v, positionals } = parseArgs({ allowPositionals: true, options: { cases: { type: "string", default: "1000" }, jobs: { type: "string", default: "2" }, part: { type: "string", default: "1/1" } } });
const root = join(import.meta.dirname, "..");
/** The names of the unit tests that fail. */
function units(dir: string): string[] {
	const r = spawnSync(process.execPath, ["--test", "--test-force-exit", `--test-concurrency=${v.jobs}`, "--test-timeout=600000", ...["recovery", "space", "version", "copy", "disk", "home", "order", "layer", "layer-order", "stops", "outer", "release"].map((n) => join(dir, `test/${n}.test.ts`))], { encoding: "utf8" });
	const names = new Set([...r.stdout.matchAll(/^✖ (.*) \(/gm)].map((m) => m[1]!));
	return r.status && !names.size ? ["the tests stopped with an error"] : [...names];
}

const [part, parts] = v.part.split("/").map(Number) as [number, number];
// Without a fault, no test fails. Otherwise a result below means nothing.
for (let i = 0; i < (part === 1 ? 3 : 1); i++) {
	const failed = units(root);
	if (failed.length) throw new Error(`the correct sources fail: ${failed.join("; ")}`);
}
let missed = 0;
for (const [i, [name, file, from, to]] of FAULTS.entries()) {
	if (i % parts !== part - 1) continue;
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
			const failed = units(dir);
			how = failed.length ? `unit test: ${failed.join("; ")}` : "";
		}
		if (!how) missed++;
		console.log(`${how ? "found" : "NOT FOUND"}: ${name} ${how && `(${how})`}`);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
process.exitCode = missed ? 1 : 0;
