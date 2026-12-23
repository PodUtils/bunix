// SPDX-License-Identifier: 0BSD
// T0: random work on the model, with a power cut or a kill at a random call
// of the host interface, also while the disk recovers. Each case has some
// crashes one after the other on the same files. Then it does the same with
// small changes of one block at the same time (small.ts), and with many
// requests at the same time (many.ts).
//
//   node disk/test/sim.ts [--cases N] [--first SEED] [--jobs N] [--seed SEED -v]
import { fork } from "node:child_process";
import { availableParallelism } from "node:os";
import { parseArgs } from "node:util";
import { SegDisk, type DiskOptions } from "../src/disk.ts";
import { CKPT } from "../src/format.ts";
import { BLOCK, History, changesIn, dataOf } from "./history.ts";
import { manyCase } from "./many.ts";
import { ModelDir, PowerCut } from "./model.ts";
import { random } from "./random.ts";
import { smallCase } from "./small.ts";

const K = 1024;

export interface CaseResult {
	/** The violation, or null. */
	error: string | null;
	crashes: number;
	cuts: number;
	recoveryCuts: number;
	calls: number;
	reclaimed: number;
	stalls: number;
	/** Starts with one of the two checkpoints damaged. */
	back?: number;
	/** Crashes in the part with small changes, and in the one with many requests. */
	small?: number;
	many?: number;
}

/** One case: the result depends only on the seed. */
export async function simCase(seed: number, say: (m: string) => void = () => {}): Promise<CaseResult> {
	const r = random(seed), pick = (n: number) => Math.floor(r() * n);
	const out: CaseResult = { error: null, crashes: 0, cuts: 0, recoveryCuts: 0, calls: 0, reclaimed: 0, stalls: 0, back: 0 };
	const segment = [192 * K, 256 * K, 512 * K][pick(3)]!, blocks = 64 + pick(448), size = blocks * BLOCK;
	const dir = new ModelDir({ later: r() < 0.5, hard: seed % 2 ? random(seed ^ 0x3c6ef372) : undefined }), h = new History(blocks);
	const tight = r() < 0.15;
	const opts: DiskOptions = {
		batch: 4, maxOpen: 3 + pick(12), waitMs: 0, ckptBytes: [64 * K, 512 * K, 4096 * K][pick(3)]!,
		idle: { garbageBytes: segment / 2, garbagePart: 0.1, segmentPart: 0.1, victims: 1 + pick(3) },
		busy: { garbageBytes: segment, garbagePart: 0.3, segmentPart: 0.3, victims: 2 },
		onEvent: (e) => { if (e.type === "space" && e.state === "stalled") out.stalls++; },
		// A host that stays full: the owner makes some space.
		delay: async () => { dir.quota += 256 * K; },
	};
	let d = await SegDisk.open(dir.mount(), { ...opts, create: true });
	await d.format({ size, segment });
	if (tight) dir.quota = dir.bytes + segment * 3;

	/** If one of the two checkpoints is damaged now, the other one must be sufficient. A cut can already have damaged the other one: then this shows nothing. */
	const other = random(seed ^ 0x3c6ef372);
	const eachCheckpoint = async (): Promise<string | null> => {
		for (const name of CKPT) {
			const copy = new ModelDir();
			copy.load(dir.dump());
			if (!copy.files.has(name)) continue;
			copy.damage(name, 40);
			try {
				const x = await SegDisk.open(copy.mount(), opts), all = new Uint8Array(size);
				await x.read(0, [all]);
				const bad = h.check(changesIn(all), true, true);
				if (bad) return `without ${name}: ${bad}`;
				out.back = out.back! + 1;
			} catch (e) {
				if (!String(e).includes("both checkpoints are damaged")) return `without ${name}: ${(e as Error).stack}`;
			}
		}
		return null;
	};
	const isCut = (e: unknown) => e instanceof PowerCut || dir.off;
	const file = random(seed ^ 0x510e527f), some = (n: number) => Math.floor(file() * n);
	const read = async (first: number, count: number): Promise<void> => {
		const got = new Uint8Array(count * BLOCK);
		await d.read(first * BLOCK, [got]);
		const bad = h.wrong(changesIn(got, first), first);
		if (bad) throw new Error(bad);
	};
	/** A program that writes a file: complete clusters in order, with flushes between them, and it reads back the newest ones. */
	const stream = async (): Promise<void> => {
		const n = Math.min(2 + some(6), blocks >> 4), from = some((blocks >> 4) - n + 1);
		for (let c = from; c < from + n; c++) {
			await d.write(c * 16 * BLOCK, [dataOf(h.change(c * 16, 16, false), c * 16, 16)]);
			for (let i = some(4); i > 0; i--) {
				const op = h.op, first = Math.max(from, c - some(3));
				if (file() < 0.6) await read(first * 16, (c + 1 - first) * 16);
				else {
					await d.flush();
					h.flushed = Math.max(h.flushed, op);
				}
			}
		}
	};
	const rounds = 1 + pick(5);
	for (let round = 0; round < rounds; round++) {
		// The cut comes at a random call. Most sessions have 100 to 600 calls.
		dir.cutAt = dir.calls + 1 + pick([30, 200, 800][pick(3)]!);
		let work: Promise<unknown> = Promise.resolve();
		try {
			for (let i = 40 + pick(400); i > 0; i--) {
				const k = r(), count = 1 + pick(k < 0.05 ? Math.min(blocks, 128) : Math.min(blocks, 20)), first = pick(blocks - count + 1);
				if (file() < 0.02) await stream();
				if (k < 0.6) {
					const data = dataOf(h.change(first, count, false), first, count), cut = pick(count) * BLOCK;
					await d.write(first * BLOCK, cut ? [data.subarray(0, cut), data.subarray(cut)] : [data]);
				} else if (k < 0.7) {
					h.change(first, count, true);
					await (r() < 0.5 ? d.discard(first * BLOCK, count * BLOCK) : d.writeZeroes(first * BLOCK, count * BLOCK));
				} else if (k < 0.85) {
					const op = h.op, p = d.flush();
					if (p && r() < 0.5) {
						// The guest continues with other requests during the flush.
						work = Promise.all([work, p.then(() => { h.flushed = Math.max(h.flushed, op); }, (e) => { if (!isCut(e)) throw e; })]);
					} else {
						await p;
						h.flushed = Math.max(h.flushed, op);
					}
				} else if (k < 0.93) {
					// The collector runs at the same time as the requests that follow.
					const p = d.maintain(r() < 0.7, () => new Promise((res) => setImmediate(res)));
					if (r() < 0.5) await p;
					else work = Promise.all([work, p.catch((e) => { if (!isCut(e)) throw e; })]);
				} else if (k < 0.935 && round < rounds - 1) {
					await work;
					await d.stop();
					d = await SegDisk.open(dir.mount(), opts);
				} else await read(first, count);
			}
			await work;
		} catch (e) {
			if (!isCut(e)) {
				out.error = `seed ${seed}: ${(e as Error).stack}`;
				return out;
			}
		}
		out.reclaimed += d.complete ? d.info().reclaimed! : 0;
		dir.off = true;
		await work.catch(() => {});
		await new Promise((res) => setImmediate(res));
		// Recover. The power can go off again while it does.
		for (let again = 0; ; again++) {
			out.crashes++;
			const power = r() < 0.7;
			if (power) {
				dir.powerCut(r);
				out.cuts++;
			} else dir.kill();
			if (other() < 0.25) {
				const bad = await eachCheckpoint();
				if (bad) {
					out.error = `seed ${seed}, round ${round}, turn ${again}: ${bad}`;
					return out;
				}
			}
			dir.cutAt = again < 3 && r() < 0.4 ? dir.calls + 1 + pick(30) : Infinity;
			try {
				d = await SegDisk.open(dir.mount(), opts);
				if (!d.complete) throw new Error("the disk is gone");
				const all = new Uint8Array(size);
				await d.read(0, [all]);
				dir.cutAt = Infinity;
				const bad = h.check(changesIn(all), true);
				if (bad) {
					out.error = `seed ${seed}, round ${round}, turn ${again}: ${bad}`;
					return out;
				}
				if (!power && other() < 0.4) {
					// The guest has seen this content, so a power cut now must leave it.
					dir.powerCut(other);
					out.crashes++;
					out.cuts++;
					d = await SegDisk.open(dir.mount(), opts);
					await d.read(0, [all]);
					const lost = h.check(changesIn(all), true);
					if (lost) {
						out.error = `seed ${seed}, round ${round}, turn ${again}, a cut after the start: ${lost}`;
						return out;
					}
				}
				say(`round ${round}: ${JSON.stringify(d.recovery)}, change ${h.op}, flushed ${h.flushed}`);
				break;
			} catch (e) {
				if (!isCut(e)) {
					out.error = `seed ${seed}, round ${round}, turn ${again}: ${(e as Error).stack}`;
					return out;
				}
				out.recoveryCuts++;
				dir.off = true;
				await new Promise((res) => setImmediate(res));
			}
		}
	}
	out.calls = dir.calls;
	return out;
}

/** The case of simCase(), and those of small.ts and many.ts. */
async function allCases(seed: number, say?: (m: string) => void): Promise<CaseResult> {
	const out = await simCase(seed, say);
	if (out.error) return out;
	const small = await smallCase(seed), many = small.error ? small : await manyCase(seed);
	return { ...out, error: small.error ?? many.error, small: small.crashes, many: many.crashes };
}

/** Run seeds first .. first + count - 1 in `jobs` processes; the result is the exit code. */
export async function runMany(file: string, args: string[], first: number, count: number, jobs: number): Promise<{ total: Record<string, number>; errors: string[] }> {
	const total: Record<string, number> = {}, errors: string[] = [], step = 250;
	let next = first;
	await Promise.all(Array.from({ length: jobs }, () => new Promise<void>((done, fail) => {
		const child = fork(file, [...args, "--worker"]);
		const more = () => {
			if (next >= first + count) return void child.disconnect();
			child.send({ first: next, count: Math.min(step, first + count - next) });
			next += step;
		};
		child.on("message", (m: { sum: Record<string, number>; errors: string[] }) => {
			for (const k in m.sum) total[k] = (total[k] ?? 0) + m.sum[k]!;
			errors.push(...m.errors);
			more();
		});
		child.on("exit", (code) => (code ? fail(new Error(`a worker ended with ${code}`)) : done()));
		more();
	})));
	return { total, errors };
}

/** The other side of runMany(). */
export function serveCases(run: (seed: number) => Promise<object & { error: string | null }>): void {
	process.on("message", async (m: { first: number; count: number }) => {
		const sum: Record<string, number> = { cases: 0, failed: 0 }, errors: string[] = [];
		for (let s = m.first; s < m.first + m.count; s++) {
			const c = await run(s);
			sum.cases!++;
			if (c.error) {
				sum.failed!++;
				if (errors.length < 3) errors.push(c.error);
			}
			for (const [k, v] of Object.entries(c)) if (typeof v === "number") sum[k] = (sum[k] ?? 0) + v;
		}
		process.send!({ sum, errors });
	});
}

if (import.meta.main) {
	const { values: v } = parseArgs({ options: {
		cases: { type: "string", default: "20000" }, first: { type: "string", default: "1" }, jobs: { type: "string", default: String(availableParallelism()) },
		seed: { type: "string" }, verbose: { type: "boolean", short: "v" }, worker: { type: "boolean" },
	} });
	if (v.worker) serveCases(allCases);
	else if (v.seed) console.log(await allCases(Number(v.seed), v.verbose ? console.log : undefined));
	else {
		const t = performance.now(), { total, errors } = await runMany(import.meta.filename, [], Number(v.first), Number(v.cases), Number(v.jobs));
		for (const e of errors.slice(0, 5)) console.log(e);
		console.log(JSON.stringify({ ...total, seconds: Math.round((performance.now() - t) / 1000) }));
		process.exitCode = total.failed ? 1 : 0;
	}
}
