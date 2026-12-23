// SPDX-License-Identifier: 0BSD
// Takes the disk of a stopped machine out of the browser, as a power cut
// would leave it, and lets e2fsck and debugfs look at it.

import { execFileSync, spawnSync } from "node:child_process";
import { closeSync, ftruncateSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { Codec } from "../../disk/src/codec.ts";
import { BLOCK, CLUSTER, CLUSTER_BLOCKS, DATA, HEADER, MAX_RECORD, RAW, checkRecord, getHeader, padded, popcount } from "../../disk/src/format.ts";
import { END, recordSeed } from "../../disk/src/pack.ts";
import { need, type Chrome } from "./chrome.ts";
import type { TestSite } from "./site.ts";

/** Write the pack into a sparse raw image. The result is the size of the disk. */
export function unpack(pack: Uint8Array, file: string): number {
	const c = new Codec([MAX_RECORD, CLUSTER + 64]), [io, out] = c.buffers as [number, number], dv = new DataView(pack.buffer, pack.byteOffset, pack.length);
	// The records have the hash of the header as their seed.
	const HEAD = 64, seed = recordSeed(pack.subarray(0, HEAD)), n = dv.getUint32(24, true), size = (JSON.parse(new TextDecoder().decode(pack.subarray(HEAD, HEAD + n))) as { size: number }).size;
	const fd = openSync(file, "w");
	ftruncateSync(fd, size);
	for (let at = HEAD + n; ;) {
		const len = dv.getUint32(at + 20, true), all = padded(HEADER + len);
		c.u8.set(pack.subarray(at, at + all), io);
		const r = getHeader(c, io);
		if (!r || !checkRecord(c, io, r, seed)) throw new Error(`the pack is damaged at ${at}`);
		at += all;
		if (r.type === END) break;
		const bytes = popcount(r.mask) * BLOCK;
		if (r.type !== DATA || r.codec !== RAW && !c.decompress(io + HEADER, r.length, out, bytes)) throw new Error("a record of the pack is damaged");
		const from = r.codec === RAW ? io + HEADER : out;
		for (let b = 0, k = 0; b < CLUSTER_BLOCKS; b++) if (r.mask >> b & 1) writeSync(fd, c.u8, from + k++ * BLOCK, BLOCK, r.where * CLUSTER + b * BLOCK);
	}
	closeSync(fd);
	return size;
}

/** Serves the tools worker, and takes what it posts. */
export class Tools {
	parts: Buffer[] = [];
	/** For the operation "fill": the files of another machine. */
	serve: { file: string; list: unknown } | null = null;
	readonly first = (req: IncomingMessage, res: ServerResponse, path: string): boolean => {
		const head = { "cross-origin-embedder-policy": "require-corp", "cross-origin-resource-policy": "same-origin", "cross-origin-opener-policy": "same-origin" };
		if (path === "/tools/worker.js") return !!res.writeHead(200, { ...head, "content-type": "text/javascript" }).end(readFileSync(join(need("WORK"), "tools/tools-worker.js")));
		if (path === "/tools/") return !!res.writeHead(200, { ...head, "content-type": "text/html" }).end("<!doctype html><title>tools</title>");
		if (path === "/tools/copy" && this.serve) return !!res.writeHead(200, { ...head, "content-type": "application/octet-stream", list: encodeURIComponent(JSON.stringify(this.serve.list)) }).end(readFileSync(this.serve.file));
		if (path !== "/tools/put") return false;
		req.on("data", (b: Buffer) => this.parts.push(b)).on("end", () => res.writeHead(200).end());
		return true;
	};

	/** Run one operation of tools-worker.ts in a page of its own. */
	async run<T>(b: Chrome, s: TestSite, op: string): Promise<T> {
		const p = await b.ctx.newPage();
		try {
			await p.goto(`${s.url}tools/`);
			const r = await p.evaluate(async (op) => {
				const w = new Worker("/tools/worker.js", { type: "module" });
				return new Promise<{ value?: unknown; error?: string }>((done) => {
					w.onmessage = (e) => done(e.data as { value?: unknown });
					w.onerror = (e) => done({ error: e.message || "the worker did not start" });
					w.postMessage({ op, to: `${location.origin}/tools/put` });
				});
			}, op);
			if (r.error) throw new Error(r.error);
			return r.value as T;
		} finally {
			await p.close();
		}
	}
}

export interface Checked {
	gen: number;
	/** The journal had work to do. */
	replay: boolean;
	image: string;
}

/**
 * What a mount after a power cut also does: replay the journal, end the
 * deletes on the orphan list, and count the free blocks again (ext4 does not
 * write the sums of the superblock with each change). All else is damage.
 */
const NORMAL = /recovering journal|orphan|count wrong|^\s*$|files? \(.*blocks$|: clean|^Pass \d|^e2fsck |FILE SYSTEM WAS MODIFIED/i;

/** Check the ext4 file system. Null: there is no disk. The image stays for more looks. */
export async function fsck(b: Chrome, s: TestSite, t: Tools, image: string): Promise<Checked | null> {
	t.parts = [];
	const info = await t.run<{ gen: number } | null>(b, s, "disk");
	if (!info) return null;
	if (process.platform === "win32") {
		// There is no e2fsck on Windows. Keep the newest disk, and check it on Linux: node test/fsck.ts FILE...
		writeFileSync(`${image}.pack`, Buffer.concat(t.parts));
		return { gen: info.gen, replay: true, image };
	}
	return { gen: info.gen, ...check(Buffer.concat(t.parts), image) };
}

/** Check a pack: replay the journal, and then nothing may be wrong. */
export function check(pack: Uint8Array, image: string): Omit<Checked, "gen"> {
	rmSync(image, { force: true });
	unpack(pack, image);
	const features = execFileSync("dumpe2fs", ["-h", image], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
	const f = spawnSync("e2fsck", ["-fp", image], { encoding: "utf8" }), lines = `${f.stdout}${f.stderr}`.split("\n");
	const odd = lines.filter((l, i) => !NORMAL.test(l) && !(l === "CLEARED." && /orphan/.test(lines[i - 1] ?? "")));
	if (f.status! > 1 || odd.length) throw new Error(`e2fsck -fp: ${f.status}\n${odd.join("\n")}`);
	const r = spawnSync("e2fsck", ["-fn", image], { encoding: "utf8" });
	if (r.status !== 0) throw new Error(`e2fsck: ${r.status}\n${r.stdout}\n${r.stderr}`);
	return { replay: /needs_recovery/.test(features), image };
}

if (process.argv[1] === import.meta.filename) for (const f of process.argv.slice(2)) {
	console.log(f, JSON.stringify(check(readFileSync(f), `${f}.img`)));
	rmSync(`${f}.img`);
}

/** A file of the root of the machine, from the raw image, without the machine. */
export function readFile(image: string, path: string, distro = "web"): Buffer {
	return execFileSync("debugfs", ["-R", `cat /distros/${distro}/upper${path}`, image], { stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1 << 28 });
}
