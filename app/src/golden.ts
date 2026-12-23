// SPDX-License-Identifier: 0BSD
// The golden machine: a machine that the build started once, before it had an
// identity (podos, web/image, `web-snapshot golden`). Each new user gets a copy of
// its disk and its memory, and makes a new identity in it.
//
//   8 bytes  "BXGOLD2\n"
//   u32      length of the JSON head (GoldenHead)
//   head     JSON
//   disk     an export of disk/, format "pack"
//   memory   a gzip stream: the runs (u32 page, u32 count), then the pages
//
// The disk comes first, because the memory is only good for that disk. The
// memory goes from the network straight into the memory of the new kernel.

import type { SnapMeta } from "../../mem/src/guard.ts";

export const GOLDEN_MAGIC = "BXGOLD2\n";
export const PAGE = 4096;

export interface GoldenHead {
	meta: SnapMeta;
	/** The hash of the image that the machine lies on, and those of the layers over it. */
	image: string;
	layers?: string[];
	/** Bytes of the export of the disk. */
	disk: { bytes: number };
	memory: { runs: number; pages: number };
}

/** Takes exact counts of bytes from a stream. */
export class Taker {
	#r: ReadableStreamDefaultReader<Uint8Array>;
	#have: Uint8Array = new Uint8Array(0);

	constructor(s: ReadableStream<Uint8Array>) {
		this.#r = s.getReader();
	}

	/** Some bytes, at most `most`; null at the end. The array is good until the next call. */
	async some(most: number): Promise<Uint8Array | null> {
		while (!this.#have.length) {
			const { value, done } = await this.#r.read();
			if (done) return null;
			this.#have = value;
		}
		const b = this.#have.subarray(0, most);
		this.#have = this.#have.subarray(b.length);
		return b;
	}

	async fill(dst: Uint8Array): Promise<void> {
		for (let at = 0; at < dst.length;) {
			const b = await this.some(dst.length - at);
			if (!b) throw new Error("the golden machine is not complete");
			dst.set(b, at);
			at += b.length;
		}
	}

	async bytes(n: number): Promise<Uint8Array<ArrayBuffer>> {
		const b = new Uint8Array(n);
		await this.fill(b);
		return b;
	}

	/** The next `n` bytes, or all that are left, as a stream of their own. Read it to its end before the next call. */
	section(n = Infinity): ReadableStream<Uint8Array<ArrayBuffer>> {
		let left = n;
		return new ReadableStream({
			pull: async (ctl) => {
				const b = left ? await this.some(Math.min(left, 1 << 20)) : null;
				if (!b) {
					if (left && left !== Infinity) throw new Error("the golden machine is not complete");
					return void ctl.close();
				}
				left -= b.length;
				ctl.enqueue(b.slice());
			},
		});
	}

	cancel(): void {
		void this.#r.cancel().catch(() => {});
	}
}

export class GoldenReader {
	readonly head: GoldenHead;
	#t: Taker;
	private constructor(t: Taker, head: GoldenHead) {
		this.#t = t;
		this.head = head;
	}

	static async open(s: ReadableStream<Uint8Array>): Promise<GoldenReader> {
		const t = new Taker(s), first = await t.bytes(12);
		if (new TextDecoder().decode(first.subarray(0, 8)) !== GOLDEN_MAGIC) throw new Error("this is not a golden machine");
		const n = new DataView(first.buffer).getUint32(8, true);
		if (n > 1 << 20) throw new Error("the head of the golden machine is damaged");
		return new GoldenReader(t, JSON.parse(new TextDecoder().decode(await t.bytes(n))) as GoldenHead);
	}

	disk(): ReadableStream<Uint8Array<ArrayBuffer>> {
		return this.#t.section(this.head.disk.bytes);
	}

	/**
	 * Write the pages into `dst`, which is zero from `usedEnd` on, and clear
	 * the pages below it that the golden machine does not have.
	 */
	async memory(dst: Uint8Array, usedEnd: number): Promise<{ pages: number; bytes: number; ms: number }> {
		const t0 = performance.now(), { runs, pages } = this.head.memory;
		const plain = this.#t.section().pipeThrough(new DecompressionStream("gzip"));
		const t = new Taker(plain), list = new Uint32Array((await t.bytes(runs * 8)).buffer);
		const dirty = Math.min(Math.ceil(usedEnd / PAGE), dst.length / PAGE);
		let next = 0, seen = 0;
		const clearTo = (p: number) => {
			const to = Math.min(p, dirty);
			if (next < to) dst.fill(0, next * PAGE, to * PAGE);
		};
		for (let i = 0; i < runs; i++) {
			const p = list[2 * i]!, n = list[2 * i + 1]!;
			if (p < next || !n || (p + n) * PAGE > dst.length) throw new Error("the golden machine is damaged");
			clearTo(p);
			await t.fill(dst.subarray(p * PAGE, (p + n) * PAGE));
			next = p + n;
			seen += n;
		}
		clearTo(dirty);
		// The end of the compressed stream carries its checksum.
		if (seen !== pages || await t.some(1)) throw new Error("the golden machine is damaged");
		return { pages, bytes: pages * PAGE, ms: performance.now() - t0 };
	}

	cancel(): void {
		this.#t.cancel();
	}
}
