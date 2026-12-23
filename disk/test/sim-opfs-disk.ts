// SPDX-License-Identifier: 0BSD
// The baseline on the same model: random work on OpfsDisk of unkernel, with
// a power cut or a kill at a random call. The rule is the weaker one: each
// sector must be from the last completed flush or later.
//
//   UNKERNEL=/path/to/unkernel node disk/test/sim-opfs-disk.ts [--cases N] [--names safe] [--crash cut|kill|both] [--seed SEED]
//
// --names safe makes each name durable at once, which shows the faults that
// do not come from names. --crash both is a kill, a start that reads the
// disk, and then a power cut before the guest writes: the disk must still
// have what the guest read.
import { availableParallelism } from "node:os";
import { parseArgs } from "node:util";
import { BLOCK, History, changesIn, dataOf } from "./history.ts";
import { ModelDir, PowerCut } from "./model.ts";
import { random } from "./random.ts";
import { runMany, serveCases, type CaseResult } from "./sim.ts";

const { values: v } = parseArgs({ options: {
	cases: { type: "string", default: "3000" }, first: { type: "string", default: "1" }, jobs: { type: "string", default: String(availableParallelism()) },
	names: { type: "string", default: "real" }, crash: { type: "string", default: "cut" }, seed: { type: "string" }, worker: { type: "boolean" },
} });
if (!process.env.UNKERNEL) throw new Error("set UNKERNEL to a checkout of unkernel");
const { OpfsDisk, OPFS_EXTENT } = await import(`${process.env.UNKERNEL}/js/core/opfs-disk.ts`);

/** The work uses the first blocks of each extent only, so that the model stays small. */
const PER_EXTENT = 16;

async function opfsCase(seed: number): Promise<CaseResult> {
	const r = random(seed), pick = (n: number) => Math.floor(r() * n);
	const out: CaseResult = { error: null, crashes: 0, cuts: 0, recoveryCuts: 0, calls: 0, reclaimed: 0, stalls: 0 };
	const extents = 2 + pick(5), size = extents * OPFS_EXTENT, h = new History(extents * PER_EXTENT);
	const dir = new ModelDir({ safeNames: v.names === "safe" });
	const at = (b: number) => Math.floor(b / PER_EXTENT) * OPFS_EXTENT + b % PER_EXTENT * BLOCK;
	const open = () => OpfsDisk.open(dir.mount(), { name: "sim", log: () => {}, waitMs: 0, maxOpen: 2 + pick(6) });
	let d = await open();
	await d.format({ identity: "sim", size });
	// The page makes the disk long before the work starts: its first names are durable.
	await dir.mount().syncNames();
	const isCut = (e: unknown) => e instanceof PowerCut || dir.off;
	dir.cutAt = dir.calls + 1 + pick([30, 150, 400][pick(3)]!);
	try {
		for (let i = 40 + pick(200); i > 0; i--) {
			const k = r(), e = pick(extents), n = 1 + pick(8), first = e * PER_EXTENT + pick(PER_EXTENT - n);
			if (k < 0.6) await d.write(at(first), [dataOf(h.change(first, n, false), first, n)]);
			else if (k < 0.66) {
				h.change(first, n, true);
				await d.discard(at(first), n * BLOCK);
			} else if (k < 0.72) {
				h.change(e * PER_EXTENT, PER_EXTENT, true);
				await d.discard(e * OPFS_EXTENT, OPFS_EXTENT);
			} else {
				const op = h.op;
				await d.flush();
				h.flushed = op;
			}
		}
	} catch (e) {
		if (!isCut(e)) return { ...out, error: `seed ${seed}: ${(e as Error).stack}` };
	}
	out.crashes++;
	if (v.crash === "cut") {
		dir.powerCut(r);
		out.cuts++;
	} else dir.kill();
	out.calls = dir.calls;
	/** Start, read all, and compare. The next call takes what this one found as durable. */
	const look = async (): Promise<string | null> => {
		d = await open();
		if (!d.complete) throw new Error("the disk is gone");
		const all = new Uint8Array(h.blocks * BLOCK);
		for (let b = 0; b < h.blocks; b++) await d.read(at(b), [all.subarray(b * BLOCK, (b + 1) * BLOCK)]);
		return h.check(changesIn(all), false);
	};
	try {
		let bad = await look();
		if (!bad && v.crash === "both") {
			dir.powerCut(r);
			out.cuts++;
			bad = await look();
		}
		if (bad) out.error = `seed ${seed}: ${bad}`;
	} catch (e) {
		out.error = `seed ${seed}: ${(e as Error).stack}`;
	}
	return out;
}

if (v.worker) serveCases(opfsCase);
else if (v.seed) console.log(await opfsCase(Number(v.seed)));
else {
	const t = performance.now(), args = ["--names", v.names, "--crash", v.crash];
	const { total, errors } = await runMany(import.meta.filename, args, Number(v.first), Number(v.cases), Number(v.jobs));
	for (const e of errors.slice(0, 5)) console.log(e);
	console.log(JSON.stringify({ names: v.names, crash: v.crash, ...total, seconds: Math.round((performance.now() - t) / 1000) }));
}
