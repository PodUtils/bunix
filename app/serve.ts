#!/usr/bin/env node
// SPDX-License-Identifier: 0BSD
// Serve the site on this PC. It shows what a host must do: the two headers
// for isolation, ranges, the right types, and long cache times for files
// whose name comes from their content.
//
//   node app/serve.ts [DIR] [--port 8080] [--host 127.0.0.1] [--mbit N] [--rtt MS]
//
// --mbit N shows how the site feels on a line of N Mbit/s.
//
// A browser gives Linux what it needs only on https, or on localhost.

import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import { Readable, Transform } from "node:stream";
import { brotliCompressSync, constants } from "node:zlib";

const TYPES: Record<string, string> = {
	".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json",
	".webmanifest": "application/manifest+json", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".png": "image/png",
};

export interface Options {
	/** False: a host that cannot send the headers for isolation. */
	isolation?: boolean;
	/** False: a host that ignores ranges. */
	ranges?: boolean;
	/** Sees each request first; true: it gave the answer itself. */
	first?: (req: IncomingMessage, res: ServerResponse, path: string) => boolean;
	/** Bytes a second for all answers together: a slow line. */
	rate?: number;
	/** ms before the first byte of each answer. */
	rtt?: number;
	/** Send scripts, text and wasm with brotli, as most hosts do. */
	brotli?: boolean;
	/** Called with the bytes of each answer. */
	onSent?: (path: string, bytes: number) => void;
}

/** A server for the directory `root`. It listens when the caller calls listen(). */
export function siteServer(root: string, o: Options = {}): Server {
	const base = normalize(root).replace(/[\\/]+$/, "");
	return createServer((req, res) => {
		const path = decodeURIComponent(new URL(req.url!, "http://x").pathname);
		if (o.first?.(req, res, path)) return;
		const head: Record<string, string | number> = { "cross-origin-resource-policy": "same-origin", "x-content-type-options": "nosniff" };
		if (o.isolation !== false) Object.assign(head, { "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" });
		let file = normalize(join(base, path));
		if (file !== base && !file.startsWith(base + sep) || req.method !== "GET" && req.method !== "HEAD") return void res.writeHead(404, head).end();
		if (path.endsWith("/")) file = join(file, "index.html");
		if (!existsSync(file) || !statSync(file).isFile()) return void res.writeHead(404, head).end();
		const st = statSync(file), etag = `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
		head["content-type"] = TYPES[extname(file)] ?? "application/octet-stream";
		head["cache-control"] = /^\/[pc]\/[0-9a-f]+\//.test(path) ? "public, max-age=31536000, immutable" : "no-cache";
		head.etag = etag;
		if (req.headers["if-none-match"] === etag) return void res.writeHead(304, head).end();
		let from = 0, to = st.size - 1, status = 200;
		if (o.ranges !== false) {
			head["accept-ranges"] = "bytes";
			const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
			if (m && (m[1] || m[2])) {
				if (m[1]) [from, to] = [Number(m[1]), m[2] ? Math.min(Number(m[2]), to) : to];
				else from = Math.max(0, st.size - Number(m[2]));
				if (from > to) return void res.writeHead(416, { ...head, "content-range": `bytes */${st.size}` }).end();
				status = 206;
				head["content-range"] = `bytes ${from}-${to}/${st.size}`;
			}
		}
		const packed = o.brotli && status === 200 && /javascript|text|json|wasm|svg/.test(String(head["content-type"])) && /\bbr\b/.test(String(req.headers["accept-encoding"])) ? brotli(file, etag) : null;
		if (packed) head["content-encoding"] = "br";
		head["content-length"] = packed ? packed.length : to - from + 1;
		const answer = () => {
			res.writeHead(status, head);
			if (req.method === "HEAD" || !st.size) return void res.end();
			const step = o.rate ? 16384 : 65536, data = packed ? Readable.from(slices(packed, step)) : createReadStream(file, { start: from, end: to, highWaterMark: step });
			data.on("data", (b: Buffer) => o.onSent?.(path, b.length)).on("error", () => res.destroy());
			if (o.rate) data.pipe(line(o.rate)).pipe(res);
			else data.pipe(res);
		};
		if (o.rtt) setTimeout(answer, o.rtt);
		else answer();
	});
}

const packs = new Map<string, Buffer>();
/** Quality 5 is what hosts use for files that they compress at the first request. */
function brotli(file: string, etag: string): Buffer {
	const key = `${file} ${etag}`, b = packs.get(key) ?? brotliCompressSync(readFileSync(file), { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } });
	packs.set(key, b);
	return b;
}
function* slices(b: Buffer, n: number): Generator<Buffer> {
	for (let i = 0; i < b.length; i += n) yield b.subarray(i, i + n);
}

/** When the line is free again: all answers share it. */
let free = 0;

/** A slow line of `rate` bytes a second. */
function line(rate: number): Transform {
	return new Transform({ transform(b: Buffer, _, done) {
		const now = performance.now();
		free = Math.max(free, now) + b.length / rate * 1000;
		setTimeout(() => done(null, b), free - now);
	} });
}

export function listen(s: Server, port = 0, host = "127.0.0.1"): Promise<number> {
	return new Promise((resolve, reject) => {
		s.once("error", reject);
		s.listen(port, host, () => resolve((s.address() as { port: number }).port));
	});
}

if (process.argv[1] === import.meta.filename) {
	const a = process.argv.slice(2), opt = (name: string, d: string) => {
		const i = a.indexOf(`--${name}`);
		return i < 0 ? d : a.splice(i, 2)[1]!;
	};
	const port = Number(opt("port", "8080")), host = opt("host", "127.0.0.1"), mbit = Number(opt("mbit", "0")), rtt = Number(opt("rtt", "0")), dir = a[0] ?? join(import.meta.dirname, "dist");
	if (!existsSync(join(dir, "site.json"))) {
		console.error(`serve: ${dir} has no site.json. Build the site first (app/build.sh).`);
		process.exit(1);
	}
	const got = await listen(siteServer(dir, { brotli: true, rtt, ...(mbit ? { rate: mbit * 125_000 } : {}) }), port, host);
	console.log(`http://${host === "127.0.0.1" ? "localhost" : host}:${got}/`);
}
