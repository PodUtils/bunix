// SPDX-License-Identifier: 0BSD
// Makes v1.json: the bytes of a disk of version 1, and of the same disk with
// each kind of damage or of a newer program. Run it only for a new version
// of the format, with a new name for the file. The old files stay: a later
// program must do with them what they say.
//
//   node disk/test/fixtures/make.ts OUT

import { writeFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { SegDisk, voidDisk } from "../../src/disk.ts";
import { segName } from "../../src/format.ts";
import { BLOCK, changesIn, dataOf } from "../history.ts";
import { ModelDir } from "../model.ts";
import { SLOT, changeCkpt, changeSuper, damaged, recordOf, seqOf, slotOf, textOf } from "../patch.ts";

type Files = Record<string, Uint8Array>;
const deflate = (b: Uint8Array) => Buffer.from(deflateRawSync(b, { level: 9 })).toString("base64");

/** A file as text: only the places that are different from the usual file, if it has the same length. */
function pack(b: Uint8Array | null, usual?: Uint8Array): string | [number, string][] | null {
	if (b?.length !== usual?.length || !b) return b && deflate(b);
	const out: [number, string][] = [];
	for (let i = 0; i < b.length; i++) {
		if (b[i] === usual![i]) continue;
		let end = i + 1;
		for (let k = end; k < b.length && k < end + 32; k++) if (b[k] !== usual![k]) end = k + 1;
		out.push([i, deflate(b.subarray(i, end))]);
		i = end;
	}
	return out;
}
const packAll = (f: Record<string, Uint8Array | null>, usual: Files = {}) => Object.fromEntries(Object.entries(f).map(([n, b]) => [n, pack(b, usual[n])]));
/** Change numbers whose data compresses well, and some others. */
const op = (i: number): number => {
	let n = i * 100;
	while (Math.imul(n, 0x9e3779b1) < 0 !== (i % 9 === 0)) n++;
	return n;
};

const dir = new ModelDir(), d = await SegDisk.open(dir.mount(), { create: true, batch: 3 });
await d.format({ size: 64 * BLOCK, segment: 131072, identity: "a text", machine: "m1" });
for (let i = 1; i <= 30; i++) {
	if (i === 12) await d.discard(8 * BLOCK, 4 * BLOCK);
	await d.write(i * 7 % 60 * BLOCK, [dataOf(op(i), i * 7 % 60, 1 + i % 4)]);
	if (i === 10 || i === 20) await d.keeper.checkpoint();
}
await d.flush();
const all = new Uint8Array(64 * BLOCK);
await d.read(0, [all]);
const { log, seed, seq, epoch } = d.store, seg = segName(log.seg), end = log.pos, newer = ["ckpt-a", "ckpt-b"][d.keeper.ckpt.slot]!, older = newer === "ckpt-a" ? "ckpt-b" : "ckpt-a";
dir.kill();
const base: Files = dir.dump(), sup = base.super!, top = seqOf(slotOf(sup, 0));
if (top !== seqOf(slotOf(sup, 1)) + 1) throw new Error("slot 0 is not the newer one");
await voidDisk(dir.mount());
const removed = dir.dump().super!;

const text = textOf(slotOf(sup, 0)), v2 = { version: 2, text: "a content that version 1 cannot read" }, none: Record<string, null> = Object.fromEntries(Object.keys(base).map((n) => [n, null]));
const atEnd = (r: Parameters<typeof recordOf>[0]): Files => {
	const b = base[seg]!.slice();
	b.set(recordOf(r, seed), end);
	return { [seg]: b };
};
const partial = text.replace('"complete":true', '"complete":false'), later = text.replace(/}$/, ',"later":[1,2]}');
/** Name, what an open must say, and the files that are different; null: the file is not there. */
const cases: [string, string, Record<string, Uint8Array | null>][] = [
	["as it was written", "ok", {}],
	["the newer slot is damaged", "ok", { super: damaged(sup, 100) }],
	["the older slot is damaged", "ok", { super: damaged(sup, SLOT + 100) }],
	["a feature to ignore, and a key that nobody knows", "ok", { super: changeSuper(sup, { ignore: 32, text: later }, { ignore: 32, text: later }) }],
	["the newer checkpoint is damaged", "ok", { [newer]: damaged(base[newer]!, 40) }],
	["version 2 in slot 0, version 1 in slot 1", "unsupported", { super: changeSuper(sup, v2, null) }],
	["version 1 in slot 0, version 2 in slot 1", "unsupported", { super: changeSuper(sup, null, { ...v2, seq: top + 1 }) }],
	["version 2 in both slots", "unsupported", { super: changeSuper(sup, v2, v2) }],
	["version 2 in slot 0, slot 1 is damaged", "unsupported", { super: damaged(changeSuper(sup, v2, v2), SLOT + 100) }],
	["version 2 in slot 1, slot 0 is damaged", "unsupported", { super: damaged(changeSuper(sup, v2, v2), 100) }],
	["version 2 with files that nobody knows", "unsupported", { ...none, super: changeSuper(sup, v2, v2), "data-2": new Uint8Array(70000).fill(7) }],
	["a feature to refuse", "unsupported", { super: changeSuper(sup, { refuse: 1 }, { refuse: 1 }) }],
	["a feature to refuse in the newer slot only", "unsupported", { super: changeSuper(sup, { refuse: 0x80000000 }, null) }],
	["the newer checkpoint has version 2", "unsupported", { [newer]: changeCkpt(base[newer]!, seed, { version: 2 }) }],
	["the newer checkpoint has a feature to refuse", "unsupported", { [newer]: changeCkpt(base[newer]!, seed, { refuse: 4 }) }],
	["the newer checkpoint is damaged, the older one has version 2", "unsupported", { [newer]: damaged(base[newer]!, 40), [older]: changeCkpt(base[older]!, seed, { version: 2 }) }],
	["the log goes on with an unknown type", "unsupported", atEnd({ type: 9, codec: 0, epoch, seq, length: 200 })],
	["the log goes on with an unknown codec", "unsupported", atEnd({ type: 1, codec: 7, epoch, seq, mask: 1, length: 200 })],
	["the log goes on with an unknown type in a new session", "unsupported", atEnd({ type: 9, codec: 0, epoch: epoch ^ 0x1234, seq, length: 0 })],
	["both slots are damaged", "damaged", { super: damaged(sup, 100, SLOT + 100) }],
	["the superblock is empty, the other files are not", "damaged", { super: new Uint8Array(0) }],
	["the superblock has zeros, the other files have data", "damaged", { super: new Uint8Array(2 * SLOT) }],
	["both checkpoints are damaged", "damaged", { [newer]: damaged(base[newer]!, 40), [older]: damaged(base[older]!, 40) }],
	["both checkpoints are missing", "damaged", { [newer]: null, [older]: null }],
	["a correct record is for a cluster behind the end", "damaged", atEnd({ type: 1, codec: 0, epoch, seq, mask: 1, where: 4, length: 4096 })],
	["a first format stopped in its first write", "partial", { ...none, super: slotOf(changeSuper(sup, { seq: 1, text: partial }, null), 0).subarray(0, 1000) }],
	["a format did not end", "partial", { super: changeSuper(sup, { text: partial }, { text: partial }) }],
	["a removal did not end", "partial", { super: removed, [older]: null }],
	["no files", "absent", none],
	["an empty superblock only", "absent", { ...none, super: new Uint8Array(0) }],
	["empty files, and a superblock with zeros", "absent", { ...none, super: new Uint8Array(2 * SLOT), "ckpt-a": new Uint8Array(0), "seg-0000": new Uint8Array(0) }],
];
const content = Array.from(changesIn(all)).filter((_, i) => i % 8 === 0);
writeFileSync(process.argv[2]!, `${JSON.stringify({ version: 1, content, files: packAll(base), cases: cases.map(([name, want, files]) => ({ name, want, files: packAll(files, base) })) }, null, "\t")}\n`);
