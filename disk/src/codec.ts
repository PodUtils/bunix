// SPDX-License-Identifier: 0BSD
// The codec module (codec/codec.c) and its memory. All I/O buffers of a disk
// live in this memory, so that data goes from the guest to a file with one
// copy and one compression.

import { CODEC_WASM } from "./codec-wasm.ts";

interface Exports {
	memory: WebAssembly.Memory;
	__heap_base: WebAssembly.Global;
	compress(src: number, n: number, dst: number, cap: number): number;
	decompress(src: number, clen: number, dst: number, n: number): number;
	xxh32(p: number, n: number, seed: number): number;
	zeros(p: number, blocks: number): number;
}

/** Bytes that a copy can write after the end of a buffer. */
export const SLACK = 32;

let compiled: WebAssembly.Module | undefined;

function compile(): WebAssembly.Module {
	return compiled ??= new WebAssembly.Module(Uint8Array.from(atob(CODEC_WASM), (c) => c.charCodeAt(0)));
}

export class Codec {
	/** The memory. It does not grow, so the views stay valid. */
	readonly u8: Uint8Array<ArrayBuffer>;
	readonly dv: DataView<ArrayBuffer>;
	/** Addresses of the buffers, in the order of the sizes given to the constructor. */
	readonly buffers: number[];
	#x: Exports;

	/** Make a memory with one buffer of each size (and SLACK bytes after each). */
	constructor(sizes: number[]) {
		this.#x = new WebAssembly.Instance(compile()).exports as unknown as Exports;
		let top = (this.#x.__heap_base.value as number + 63) & ~63;
		this.buffers = sizes.map((n) => {
			const at = top;
			top = (top + n + SLACK + 63) & ~63;
			return at;
		});
		const have = this.#x.memory.buffer.byteLength;
		if (top > have) this.#x.memory.grow(Math.ceil((top - have) / 65536));
		this.u8 = new Uint8Array(this.#x.memory.buffer as ArrayBuffer);
		this.dv = new DataView(this.u8.buffer);
	}

	/** Compress n bytes (at most 65536). The result is the length, or 0 if it is more than cap. */
	compress(src: number, n: number, dst: number, cap: number): number {
		return this.#x.compress(src, n, dst, cap);
	}

	/** Decompress clen bytes to exactly n bytes; false if the input is not correct. */
	decompress(src: number, clen: number, dst: number, n: number): boolean {
		return this.#x.decompress(src, clen, dst, n) === 1;
	}

	/** XXH32 of n bytes. */
	hash(p: number, n: number, seed: number): number {
		return this.#x.xxh32(p, n, seed) >>> 0;
	}

	/** A bit for each all-zero block of 4 KiB (at most 16 blocks). */
	zeros(p: number, blocks: number): number {
		return this.#x.zeros(p, blocks);
	}
}
