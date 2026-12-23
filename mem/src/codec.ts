// SPDX-License-Identifier: 0BSD
// The wasm codec (codec.zig): LZ4 blocks, XXH64 and zero pages. One Codec has
// one raw buffer of 256 KiB and one frame buffer. Each user has a Codec of its
// own: two that share one write over the bytes of each other. hash() has its
// own buffer, so it can run at any time.

export const RAW_BYTES = 256 * 1024;
export const PAGE = 4096;
/** Bytes before the payload in the frame buffer: a head and a run table. */
export const FRAME_HEAD = 544;
/** The bytes that hash() takes at once. */
const MISC = 65536;

interface Exports {
	memory: WebAssembly.Memory;
	raw_ptr(): number;
	frame_ptr(): number;
	misc_ptr(): number;
	hash_misc(len: number, seed: bigint): bigint;
	hash_raw(len: number, seed: bigint): bigint;
	hash_page(n: number): bigint;
	hash_frame(from: number, to: number, seed: bigint): bigint;
	zero_page(n: number): number;
	compress(len: number): number;
	decompress(clen: number): number;
}

export class Codec {
	/** Input of compress() and output of decompress(). */
	readonly raw: Uint8Array;
	/** Head, run table and payload of one frame. */
	readonly frame: Uint8Array;
	readonly #misc: Uint8Array;
	#x: Exports;

	/** Compile and start the module. It is small, so this is synchronous. */
	constructor(wasm: BufferSource) {
		this.#x = new WebAssembly.Instance(new WebAssembly.Module(wasm), {}).exports as unknown as Exports;
		const mem = this.#x.memory.buffer;
		this.raw = new Uint8Array(mem, this.#x.raw_ptr(), RAW_BYTES);
		this.#misc = new Uint8Array(mem, this.#x.misc_ptr(), MISC);
		this.frame = new Uint8Array(mem, this.#x.frame_ptr(), FRAME_HEAD + RAW_BYTES + Math.floor(RAW_BYTES / 255) + 16);
	}

	/** Compress raw[0, len) into the payload. Returns the compressed size. */
	compress(len: number): number {
		return this.#x.compress(len);
	}

	/** Decompress the payload into raw. Throws if the block is not correct. */
	decompress(clen: number): number {
		const n = this.#x.decompress(clen);
		if (n < 0) throw new Error("lz4: the block is not correct");
		return n;
	}

	/** Whether page `n` of raw is all zeros. */
	zeroPage(n: number): boolean {
		return this.#x.zero_page(n) !== 0;
	}

	hashRaw(len: number, seed: bigint): bigint {
		return BigInt.asUintN(64, this.#x.hash_raw(len, BigInt.asIntN(64, seed)));
	}

	/** The hash of page `n` of raw. It is never 0. */
	hashPage(n: number): bigint {
		return BigInt.asUintN(64, this.#x.hash_page(n));
	}

	hashFrame(from: number, to: number, seed: bigint): bigint {
		return BigInt.asUintN(64, this.#x.hash_frame(from, to, BigInt.asIntN(64, seed)));
	}

	/** XXH64 of any bytes, 64 KiB at a time (each part seeds the next). It does not touch raw and frame. */
	hash(bytes: Uint8Array, seed = 0n): bigint {
		let h = seed;
		for (let at = 0; at < bytes.length || at === 0; at += MISC) {
			const part = bytes.subarray(at, at + MISC);
			this.#misc.set(part);
			h = BigInt.asUintN(64, this.#x.hash_misc(part.length, BigInt.asIntN(64, h)));
		}
		return h;
	}
}
