// SPDX-License-Identifier: 0BSD
// Reads a saved machine from its first to its last byte and writes nothing.
// An import replaces the machine of the user, so a damaged file must be found
// before it starts.

import { Codec } from "../../disk/src/codec.ts";
import { CLUSTER, DATA, HEADER, MAX_RECORD, checkRecord, getHeader, padded } from "../../disk/src/format.ts";
import { END, PACK_MAGIC, PACK_SEED, type PackHead } from "../../disk/src/image.ts";
import { Taker } from "./golden.ts";

/** Throws an error with the name BadFile if the file is not a complete saved machine. */
export async function checkPack(s: ReadableStream<Uint8Array>, onBytes: (done: number) => void = () => {}): Promise<PackHead> {
	const bad = (why: string) => Object.assign(new Error(why), { name: "BadFile" });
	const c = new Codec([MAX_RECORD, 65536]), [io, text] = c.buffers as [number, number], t = new Taker(s);
	let at = 0;
	const take = async (n: number, to: number) => {
		await t.fill(c.u8.subarray(to, to + n)).catch(() => { throw bad("the file ends too early"); });
		onBytes(at += n);
	};
	try {
		await take(16, io);
		if (new TextDecoder().decode(c.u8.slice(io, io + 8)) !== PACK_MAGIC) throw bad("this is not a saved Linux");
		const n = c.dv.getUint32(io + 8, true), hash = c.dv.getUint32(io + 12, true);
		if (n > 65536) throw bad("the head of the file is damaged");
		await take(n, text);
		if (c.hash(text, n, PACK_SEED) !== hash) throw bad("the head of the file is damaged");
		const head = JSON.parse(new TextDecoder().decode(c.u8.slice(text, text + n))) as PackHead;
		for (let i = 0; ; i++) {
			await take(HEADER, io);
			const length = c.dv.getUint32(io + 20, true);
			if (length > CLUSTER) throw bad(`the file is damaged at byte ${at}`);
			await take(padded(HEADER + length) - HEADER, io + HEADER);
			const r = getHeader(c, io);
			if (!r || !checkRecord(c, io, r, PACK_SEED) || r.seq !== i) throw bad(`the file is damaged at byte ${at}`);
			if (r.type === END) return head;
			if (r.type !== DATA) throw bad(`the file is damaged at byte ${at}`);
		}
	} finally {
		t.cancel();
	}
}
