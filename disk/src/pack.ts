// SPDX-License-Identifier: 0BSD
// The image of a disk that a user keeps (a "pack"), and its only decoder.
// The check before an import and the import use the same code, so an image
// that passes the check is an image that the import can read.
//
//   header   the first 64 bytes are the same in each version, with the rule
//            of slots.ts: 8 bytes magic, then the u32 words hash (of all that
//            follows in the header), version, features to refuse, to ignore,
//            length of the JSON. The JSON (PackHead) comes after them.
//   records  one DATA record of format.ts for each cluster with data, in
//            order. The hash of the header is their seed. So a record of a
//            different image, or of a different state of the disk, is wrong.
//   end      a record END with the count of the others. Nothing follows it.

import { CorruptDiskError, UnsupportedDiskError } from "./backend.ts";
import { Codec } from "./codec.ts";
import { BLOCK, CLUSTER, CLUSTER_BLOCKS, DATA, HEADER, LZ4, MAX_RECORD, RAW, checkRecord, getHeader, padded, popcount } from "./format.ts";
import { VERSION, mustKnow } from "./slots.ts";
import type { Point } from "./super.ts";

const MAGIC = "SEGPACK\n", HEAD = 64;
export const END = 5;
/** The seed of the header. */
export const PACK_SEED = 0x7061636b;

export interface PackHead {
	/** The content is this point. */
	point: Point;
	size: number;
	identity: string;
	/** Blocks with data. */
	blocks: number;
}

/** The blocks of `mask` in cluster c, without gaps. `data` is correct until the next cluster. */
export interface Cluster {
	c: number;
	mask: number;
	data: Uint8Array;
}

/** `scratch` is a buffer of the codec with room for the header. */
export function packHead(c: Codec, scratch: number, h: PackHead): Uint8Array<ArrayBuffer> {
	const json = new TextEncoder().encode(JSON.stringify(h)), out = new Uint8Array(HEAD + json.length), dv = new DataView(out.buffer);
	for (let i = 0; i < 8; i++) out[i] = MAGIC.charCodeAt(i);
	[VERSION, 0, 0, json.length].forEach((v, i) => dv.setUint32(12 + 4 * i, v, true));
	out.set(json, HEAD);
	c.u8.set(out, scratch);
	dv.setUint32(8, c.hash(scratch + 12, out.length - 12, PACK_SEED), true);
	return out;
}

/** The seed of the records of the image with this header. */
export const recordSeed = (head: Uint8Array): number => new DataView(head.buffer, head.byteOffset).getUint32(8, true);

const count = (x: unknown, max = Number.MAX_SAFE_INTEGER): x is number => Number.isSafeInteger(x) && (x as number) >= 0 && (x as number) <= max;

function isHead(h: PackHead): boolean {
	return typeof h === "object" && h !== null && count(h.size, 0xffffffff * BLOCK) && h.size > 0 && h.size % BLOCK === 0 && count(h.blocks, h.size / BLOCK)
		&& typeof h.identity === "string" && typeof h.point?.id === "string" && /^[0-9a-f]{32}$/.test(h.point.id) && count(h.point.gen);
}

/** Reads an image from a stream. All that is not exactly right is a CorruptDiskError or an UnsupportedDiskError. */
export class ImageReader {
	/** Bytes that are complete. */
	bytes = 0;
	/** See recordSeed(). After head(). */
	seed = 0;
	#r: ReadableStreamDefaultReader<Uint8Array>;
	#have: Uint8Array = new Uint8Array(0);
	#c = new Codec([MAX_RECORD, CLUSTER]);

	constructor(s: ReadableStream<Uint8Array>) {
		this.#r = s.getReader();
	}

	/** The next n bytes, or fewer at the end of the stream. They are correct until the next call. */
	async take(n: number): Promise<Uint8Array> {
		if (this.#have.length < n) {
			const parts = [this.#have];
			let have = this.#have.length;
			while (have < n) {
				const { value, done } = await this.#r.read();
				if (done) break;
				parts.push(value);
				have += value.length;
			}
			const all = new Uint8Array(have);
			let at = 0;
			for (const p of parts) {
				all.set(p, at);
				at += p.length;
			}
			this.#have = all;
		}
		const got = this.#have.subarray(0, n);
		this.#have = this.#have.subarray(got.length);
		this.bytes += got.length;
		return got;
	}

	/** The header of a pack, or null if the image is something else. Then take() gives all bytes from the first one. */
	async head(): Promise<PackHead | null> {
		const h = (await this.take(HEAD)).slice(), dv = new DataView(h.buffer), c = this.#c, at = c.buffers[0]!;
		if ([...MAGIC].some((ch, i) => i < h.length ? h[i] !== ch.charCodeAt(0) : !h.length)) {
			const all = new Uint8Array(h.length + this.#have.length);
			all.set(h);
			all.set(this.#have, h.length);
			this.#have = all;
			this.bytes = 0;
			return null;
		}
		const n = h.length === HEAD ? dv.getUint32(24, true) : 0, json = (await this.take(Math.min(n, CLUSTER - HEAD))).slice();
		if (!n || json.length !== n) throw new CorruptDiskError("the image is not complete");
		c.u8.set(h, at);
		c.u8.set(json, at + HEAD);
		if (c.hash(at + 12, HEAD - 12 + n, PACK_SEED) !== dv.getUint32(8, true)) throw this.#damaged();
		mustKnow("the image", dv.getUint32(12, true), dv.getUint32(16, true));
		let head: PackHead;
		try {
			head = JSON.parse(new TextDecoder().decode(json)) as PackHead;
		} catch {
			throw this.#damaged();
		}
		if (!isHead(head)) throw this.#damaged();
		this.seed = recordSeed(h);
		return head;
	}

	#damaged(): CorruptDiskError {
		return new CorruptDiskError(`the image is damaged before byte ${this.bytes}`);
	}

	/** All clusters of a pack, after head(). It ends only if the image is complete, with nothing after its end. */
	async *clusters(head: PackHead): AsyncGenerator<Cluster> {
		const c = this.#c, [io, out] = c.buffers as [number, number], last = head.size / BLOCK;
		for (let i = 0, blocks = 0, before = -1; ; i++) {
			const h = (await this.take(HEADER)).slice();
			if (h.length < HEADER) throw new CorruptDiskError("the image is not complete");
			c.u8.set(h, io);
			const r = getHeader(c, io);
			if (!r) throw this.#damaged();
			const rest = await this.take(padded(HEADER + r.length) - HEADER);
			if (rest.length < padded(HEADER + r.length) - HEADER) throw new CorruptDiskError("the image is not complete");
			c.u8.set(rest, io + HEADER);
			if (!checkRecord(c, io, r, this.seed) || r.seq !== i || r.epoch || rest.subarray(r.length).some((x) => x)) throw this.#damaged();
			if (r.type !== DATA && r.type !== END || r.codec !== RAW && r.codec !== LZ4) throw new UnsupportedDiskError(`the image (record ${r.type}/${r.codec})`, VERSION, 0);
			if (r.type === END) {
				if (r.arg !== i || r.length || r.mask || r.where || r.codec !== RAW || blocks !== head.blocks) throw this.#damaged();
				if ((await this.take(1)).length) throw new CorruptDiskError("the image has bytes after its end");
				return;
			}
			const n = popcount(r.mask), top = r.where * CLUSTER_BLOCKS + 32 - Math.clz32(r.mask);
			if (!n || r.arg || r.where <= before || top > last) throw this.#damaged();
			if (r.codec === RAW ? r.length !== n * BLOCK : !c.decompress(io + HEADER, r.length, out, n * BLOCK)) throw this.#damaged();
			const from = r.codec === RAW ? io + HEADER : out;
			before = r.where;
			blocks += n;
			yield { c: r.where, mask: r.mask, data: c.u8.subarray(from, from + n * BLOCK) };
		}
	}

	stop(why: unknown): void {
		this.#r.cancel(why).catch(() => {});
	}
}

/**
 * Read a complete image and write nothing. The result is the header of a
 * pack. A raw image has nothing to check, and the result is null.
 */
export async function checkImage(stream: ReadableStream<Uint8Array>, onProgress?: (done: number) => void): Promise<PackHead | null> {
	const p = new ImageReader(stream);
	try {
		const head = await p.head();
		if (head) for await (const _ of p.clusters(head)) onProgress?.(p.bytes);
		else p.stop("not a pack");
		return head;
	} catch (e) {
		p.stop(e);
		throw e;
	}
}
