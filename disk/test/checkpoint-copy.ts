// SPDX-License-Identifier: 0BSD
import type { SegDisk } from "../src/disk.ts";
import { BLOCK } from "../src/format.ts";

/** Keep an earlier read of the same slot. Replace only the private copy for export. */
export async function plantCopy(d: SegDisk, fault: "healthy" | "older" | "short" | "older body"): Promise<() => boolean> {
	await d.write(0, [new Uint8Array(BLOCK).fill(1)]);
	await d.flush();
	await d.write(0, [new Uint8Array(BLOCK).fill(2)]);
	await d.flush();
	await d.keeper.checkpoint();
	const f = d.keeper.files.ckpts[d.keeper.ckpt.slot]!;
	const older = new Uint8Array(d.keeper.ckpt.size);
	if (f.read(older, { at: 0 }) !== older.length) throw new Error("short baseline checkpoint");
	await d.keeper.checkpoint();
	await d.write(0, [new Uint8Array(BLOCK).fill(3)]);
	await d.flush();
	await d.write(0, [new Uint8Array(BLOCK).fill(4)]);
	await d.flush();
	const read = f.read.bind(f);
	let injected = false;
	f.read = (buf, p) => {
		if (p.at === 0 && buf.length > BLOCK) {
			if (buf.length !== older.length) throw new Error("checkpoint lengths differ");
			injected = true;
			if (fault === "older") { buf.set(older); return buf.length; }
			if (fault === "short") return 0;
			if (fault === "older body") {
				const n = read(buf, p);
				buf.set(older.subarray(BLOCK), BLOCK);
				return n;
			}
		}
		return read(buf, p);
	};
	return () => injected;
}
