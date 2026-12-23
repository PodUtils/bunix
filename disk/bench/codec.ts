// SPDX-License-Identifier: 0BSD
// Speed and size of the WebAssembly codec and of the plain JavaScript one,
// on the files named on the command line, in units of 64, 32, 16 and 4 KiB.
//
//   node disk/bench/codec.ts FILE...
import { readFileSync } from "node:fs";
import { Codec } from "../src/codec.ts";
import * as js from "./lz4-js.ts";

const c = new Codec([65536, 81920, 65536]);
const [SRC, MID, OUT] = c.buffers as [number, number, number];
const rate = (bytes: number, ms: number) => Math.round(bytes / ms / 1000) + " MB/s";

for (const file of process.argv.slice(2)) {
	const data = readFileSync(file).subarray(0, 32 << 20);
	for (const unit of [65536, 32768, 16384, 4096]) for (const kind of ["wasm", "js"]) {
		if (kind === "js" && unit !== 65536 && unit !== 4096) continue;
		let stored = 0, enc = 0, dec = 0, hash = 0;
		const mid = new Uint8Array(81920), out = new Uint8Array(unit);
		for (let round = 0; round < 2; round++) {
			stored = enc = dec = hash = 0;
			for (let p = 0; p + unit <= data.length; p += unit) {
				const src = data.subarray(p, p + unit);
				let t = performance.now(), n: number;
				if (kind === "wasm") { c.u8.set(src, SRC); n = c.compress(SRC, unit, MID, unit - unit / 16); }
				else n = js.compress(src, mid.subarray(0, unit - unit / 16));
				let u = performance.now();
				enc += u - t;
				if (n) {
					if (kind === "wasm") c.decompress(MID, n, OUT, unit);
					else js.decompress(mid.subarray(0, n), out);
				}
				t = performance.now();
				dec += t - u;
				if (kind === "wasm") c.hash(SRC, unit, 0);
				else js.xxh32(src, 0);
				u = performance.now();
				hash += u - t;
				stored += n || unit;
			}
		}
		const total = Math.floor(data.length / unit) * unit;
		console.log(`${file.split("/").pop()} ${kind} ${unit / 1024}K: ratio ${(stored / total).toFixed(3)}, compress ${rate(total, enc)}, decompress ${rate(total, dec)}, hash ${rate(total, hash)}`);
	}
}
