// SPDX-License-Identifier: 0BSD
// Compare two cuts of an 8 MiB layer on a shared 8 Mbit/s line with 80 ms RTT.
// Run with node app/test/layer-size.ts. Damage the last byte of the first piece once.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listen, siteServer } from "../serve.ts";
import { PartsFile } from "../src/parts.ts";
import { contentPath, pieceName } from "../src/release.ts";

const MiB = 2 ** 20, chunk = MiB / 4, data = Buffer.alloc(8 * MiB);
for (let i = 0; i < data.length; i++) data[i] = (i >> 18) + (i & 255);
const hash = (b: Uint8Array) => createHash("sha256").update(b).digest();
const digest = hash(data).toString("hex");
const chunks = Buffer.concat(Array.from({ length: data.length / chunk }, (_, i) =>
	hash(data.subarray(i * chunk, (i + 1) * chunk)).subarray(0, 16))).toString("base64");

async function measure(piece: number, damage: boolean): Promise<void> {
	const dir = mkdtempSync(join(tmpdir(), "layer-size-"));
	let bytes = 0, requests = 0;
	const server = siteServer(dir, { rate: 1_000_000, rtt: 80,
		onSent: (_, n) => { bytes += n; }, first: () => { requests++; return false; } });
	try {
		const port = await listen(server), url = `http://127.0.0.1:${port}/`;
		const file = new PartsFile({ bytes: data.length, digest, piece, chunks }, [url, url + "spare/"]);
		for (const prefix of ["", "spare/"]) {
			mkdirSync(join(dir, prefix, "c", digest), { recursive: true });
			for (let i = 0; i < file.count; i++) {
				const part = Buffer.from(data.subarray(i * piece, (i + 1) * piece));
				if (damage && !prefix && !i) part[part.length - 1]! ^= 1;
				writeFileSync(join(dir, prefix, contentPath(digest, pieceName(i, piece))), part);
			}
		}
		const start = performance.now();
		let next = 0;
		async function lane() {
			while (next < file.count) {
				const i = next++, from = i * piece, to = from + piece;
				const got = await new Response(await file.pieces(from, to)).arrayBuffer();
				assert.ok(data.subarray(from, to).equals(new Uint8Array(got)));
			}
		}
		await Promise.all(Array.from({ length: 6 }, lane));
		assert.equal(bytes, data.length + (damage ? piece : 0));
		assert.equal(requests, file.count + Number(damage));
		console.log(`${piece / MiB} MiB, ${damage ? "one damaged piece" : "clean"}: ${requests} requests, ${bytes} bytes, ${Math.round(performance.now() - start)} ms`);
	} finally {
		server.close();
		server.closeAllConnections();
		rmSync(dir, { recursive: true, force: true });
	}
}

for (const damage of [false, true]) for (const piece of [MiB, 4 * MiB]) await measure(piece, damage);
