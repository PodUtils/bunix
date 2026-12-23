// SPDX-License-Identifier: 0BSD
// Many requests at the same time, as a guest with a deep queue sends them:
// writes and discards of blocks that no other change has now, reads, flushes,
// the housekeeping, exports and seals, often on a host with little space, and
// then a kill or a power cut. After it, each block has a change that is not
// older than the last flush says. A read gives the newest content, or that of
// a change on its way.

import { isFull } from "../src/backend.ts";
import { SegDisk, type DiskOptions } from "../src/disk.ts";
import { momentOf } from "../src/moment.ts";
import { DAMAGED, changesIn, dataOf } from "./history.ts";
import { ModelDir, PowerCut } from "./model.ts";
import { random } from "./random.ts";

const K = 1024, BLOCK = 4096;

/** The changes of the blocks, oldest first: the number of a write, or 0 for zeros. */
class Blocks {
	readonly lists: number[][];
	/** Index of the newest change that is complete, and of the newest one that a completed flush covers. */
	done: Int32Array;
	sure: Int32Array;

	constructor(n: number) {
		this.lists = Array.from({ length: n }, () => [0]);
		this.done = new Int32Array(n);
		this.sure = new Int32Array(n);
	}

	/** The content of the blocks from `first` on must be a change with an index from `from` on, and below `to`. */
	check(first: number, bytes: Uint8Array, from: Int32Array, to?: number[]): string | null {
		const got = changesIn(bytes, first);
		for (let i = 0; i < got.length; i++) {
			const b = first + (i >> 3), op = got[i]!, list = this.lists[b]!;
			if (op === DAMAGED) return `block ${b} sector ${i & 7}: damaged data`;
			if (op !== got[i & ~7]) return `block ${b}: parts of ${got[i & ~7]} and ${op}`;
			if (list.lastIndexOf(op, (to?.[b] ?? list.length) - 1) < from[b]!) return `block ${b}: change ${op}, but change ${list[from[b]!]} must be there (${list.slice(-5).join()})`;
		}
		return null;
	}

	/** A start found these changes: they are the durable content now. */
	restart(bytes: Uint8Array): void {
		const got = changesIn(bytes);
		for (let b = 0; b < this.lists.length; b++) this.lists[b] = [got[b * 8]!];
		this.done.fill(0);
		this.sure.fill(0);
	}
}

const turn = (): Promise<void> => new Promise((f) => setImmediate(f));

/** The result is the violation, or null, and the number of crashes. `disks`: the programs that open the disk, a random one for each session. */
export async function manyCase(seed: number, disks: (typeof SegDisk)[] = [SegDisk]): Promise<{ error: string | null; crashes: number }> {
	const r = random(seed ^ 0x1f83d9ab), pick = (n: number) => Math.floor(r() * n), dir = new ModelDir({ later: r() < 0.7, hard: seed % 2 ? random(seed ^ 0x9b05688c) : undefined });
	const blocks = 256 + pick(512), segment = [192 * K, 256 * K, 1024 * K][pick(3)]!, tight = r() < 0.6, depth = [2, 8, 32][pick(3)]!;
	const rounds = 3 + pick(4);
	let error: string | null = null, waits = 0, stuck = (): void => {}, op = 0, crashes = 0;
	const isCut = (e: unknown) => e instanceof PowerCut || dir.off;
	const opts: DiskOptions = {
		batch: 4, maxOpen: 3 + pick(12), waitMs: 0, ckptBytes: [64 * K, 512 * K][pick(2)]!,
		delay: async () => {
			await turn();
			dir.quota += 64 * K;
			if (waits > 30) refuse = false;
			if (++waits > 200) stuck();
		},
	};
	/** Some hosts take no new names in most sessions, for some time. There, more sessions end without a power cut: the names stay in the cache of the host. */
	const session = random(seed ^ 0x5be0cd19), hard = session() < 0.5;
	let refuse = false;
	const open = (create: boolean): Promise<SegDisk> => {
		const be = dir.mount();
		refuse = !create && session() < (hard ? 0.8 : 0.1);
		return disks[Math.floor(session() * disks.length)]!.open({ ...be, syncNames: async () => {
			if (refuse) throw Object.assign(new Error("no names"), { name: "QuotaExceededError" });
			await be.syncNames();
		} }, { ...opts, create });
	};
	let d = await open(true);
	await d.format({ size: blocks * BLOCK, segment });
	const v = new Blocks(blocks), top = blocks >> 4;
	for (let round = 0; round < rounds; round++) {
		if (tight) dir.quota = dir.bytes + segment * pick(4) + pick(segment);
		dir.cutAt = dir.calls + 1 + pick([60, 400, 1500][pick(3)]!);
		const busy = new Uint8Array(blocks), all = new Set<Promise<void>>(), dead = new Promise<void>((f) => { stuck = () => { error ??= "the writes wait for ever"; f(); }; });
		/** `run` is a request. What it throws after the crash says nothing. A seal and an export can end with an error on a full host, a request of the guest never. */
		const go = (run: () => Promise<void>, full = false): void => {
			const p: Promise<void> = run().catch((e) => { if (!isCut(e) && !(full && isFull(e))) error ??= (e as Error).stack ?? String(e); }).finally(() => all.delete(p));
			all.add(p);
		};
		const change = (first: number, count: number, zero: boolean): void => {
			if (busy.subarray(first, first + count).some((x) => x)) return;
			busy.fill(1, first, first + count);
			const n = zero ? 0 : ++op;
			for (let b = first; b < first + count; b++) v.lists[b]!.push(n);
			go(async () => {
				await (zero ? d.discard(first * BLOCK, count * BLOCK) : d.write(first * BLOCK, [dataOf(n, first, count)]));
				waits = 0;
				for (let b = first; b < first + count; b++) v.done[b] = v.lists[b]!.length - 1;
				busy.fill(0, first, first + count);
			});
		};
		let next = 0;
		for (let i = 100 + pick(500); i > 0 && !dir.off && !error; i--) {
			const k = r(), count = 1 + pick(r() < 0.1 ? 64 : 16), first = pick(blocks - count + 1);
			// A file in order, or any place.
			if (k < 0.25) change((next = (next + 1) % top) * 16, 16, false);
			else if (k < 0.55) change(first, count, false);
			else if (k < 0.6) change(first, count, true);
			else if (k < 0.8) {
				// The newest clusters of the file, or any place.
				const near = r() < 0.6, n = Math.min(1 + pick(3), next + 1), at = near ? (next + 1 - n) * 16 : first;
				const from = v.done.slice(), bytes = new Uint8Array((near ? n * 16 : count) * BLOCK);
				go(async () => {
					await d.read(at * BLOCK, [bytes]);
					const bad = v.check(at, bytes, from);
					if (bad) error ??= `a read: ${bad}`;
				});
			} else if (k < 0.93) {
				const covers = v.done.slice(), lists = v.lists, seal = k > 0.91;
				go(async () => {
					await (seal ? d.sealLater().done : d.flush());
					if (lists === v.lists) for (let b = 0; b < blocks; b++) v.sure[b] = Math.max(v.sure[b]!, covers[b]!);
				}, seal);
			} else if (k < 0.98) go(async () => { await d.maintain(r() < 0.6, turn); });
			else go(async () => {
				// Each block of the export is what it was at one moment between these two.
				const from = v.done.slice(), lists = v.lists, m = await momentOf(d), to = lists.map((l) => l.length);
				try {
					const all = new Uint8Array(blocks * BLOCK);
					for await (const c of m.clusters()) for (let b = 0, k = 0; b < 16; b++) if (c.mask >> b & 1) all.set(c.data.subarray(k * BLOCK, ++k * BLOCK), (c.c * 16 + b) * BLOCK);
					if (lists !== v.lists) return;
					const bad = v.check(0, all, from, to);
					if (bad) error ??= `an export: ${bad}`;
				} finally {
					m.end();
				}
			}, true);
			while (all.size >= depth && !error) await Promise.race([...all, dead]);
			if (r() < 0.2) await turn();
		}
		if (!dir.off && r() < 0.5) await Promise.race([Promise.all(all), dead]);
		if (error) return { error: `many ${seed}, round ${round}: ${error}`, crashes };
		dir.off = true;
		for (let i = 0; i < 3; i++) await turn();
		crashes++;
		if (r() < (hard ? 0.4 : 0.7)) dir.powerCut(r);
		else dir.kill();
		const bytes = new Uint8Array(blocks * BLOCK);
		try {
			// Some starts have no byte of free space. They must not wait for any.
			if (session() < 0.3) dir.quota = dir.bytes;
			const before = waits;
			d = await open(false);
			if (waits !== before) throw new Error("the start waits for space");
			await d.read(0, [bytes]);
		} catch (e) {
			return { error: `many ${seed}, round ${round}: ${(e as Error).stack}`, crashes };
		}
		const bad = v.check(0, bytes, v.sure);
		if (bad) return { error: `many ${seed}, round ${round}, after the crash: ${bad}`, crashes };
		v.restart(bytes);
	}
	return { error: null, crashes };
}
