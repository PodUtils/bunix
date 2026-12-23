// SPDX-License-Identifier: 0BSD
// A static server with ranges, ETags and the headers for shared memory. It
// counts requests and can refuse them, for the tests.
//   node serve.ts <port> <dir> [<path prefix>=<dir>...]

import { createReadStream, statSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { normalize } from "node:path/posix";

const TYPES: Record<string, string> = { html: "text/html", js: "text/javascript", mjs: "text/javascript", wasm: "application/wasm" };

export interface TestServer {
	port: number;
	/** Requests for each path, and their bytes. */
	hits: Map<string, { n: number; bytes: number }>;
	/** A path that starts with one of these is answered with 503. */
	down: Set<string>;
	/** Gets the body of each POST. */
	onPost: ((path: string, body: Buffer) => void) | null;
	close(): Promise<void>;
}

export function serve(port: number, dirs: Record<string, string>): Promise<TestServer> {
	const hits: TestServer["hits"] = new Map(), down = new Set<string>();
	const server = createServer((req, res) => {
		const path = normalize(decodeURIComponent(new URL(req.url!, "http://x").pathname));
		const prefix = Object.keys(dirs).filter((p) => path.startsWith(p)).sort((a, b) => b.length - a.length)[0];
		if (req.method === "POST") {
			const parts: Buffer[] = [];
			req.on("data", (d: Buffer) => parts.push(d));
			req.on("end", () => {
				self.onPost?.(path, Buffer.concat(parts));
				res.writeHead(204).end();
			});
			return;
		}
		const head: Record<string, string | number> = {
			"cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp", "cache-control": "no-cache",
		};
		if (!prefix || [...down].some((d) => path.startsWith(d))) return void res.writeHead(prefix ? 503 : 404, head).end();
		if (path === "/blank.html") return void res.writeHead(200, { ...head, "content-type": "text/html" }).end("<!doctype html><title>blank</title>");
		let file = join(dirs[prefix]!, path.slice(prefix.length));
		try {
			if (statSync(file).isDirectory()) file = join(file, "index.html");
			const st = statSync(file), etag = `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
			head["content-type"] = TYPES[file.split(".").pop()!] ?? "application/octet-stream";
			head.etag = etag;
			head["accept-ranges"] = "bytes";
			const h = hits.get(path) ?? { n: 0, bytes: 0 };
			hits.set(path, h);
			h.n++;
			const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
			if (!m && req.headers["if-none-match"] === etag) return void res.writeHead(304, head).end();
			const from = m ? Number(m[1]) : 0, to = m && m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1;
			head["content-length"] = to - from + 1;
			if (m) head["content-range"] = `bytes ${from}-${to}/${st.size}`;
			res.writeHead(m ? 206 : 200, head);
			if (req.method === "HEAD") return void res.end();
			h.bytes += to - from + 1;
			createReadStream(file, { start: from, end: to }).pipe(res);
		} catch {
			res.writeHead(404, head).end();
		}
	});
	const self: TestServer = {
		hits, down, port, onPost: null,
		close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()); }),
	};
	return new Promise((resolve) => server.listen(port, "127.0.0.1", () => {
		self.port = (server.address() as { port: number }).port;
		resolve(self);
	}));
}

if (process.argv[1] === import.meta.filename) {
	const [port, root, ...more] = process.argv.slice(2);
	const dirs: Record<string, string> = { "/": root! };
	for (const m of more) dirs[m.split("=")[0]!] = m.split("=")[1]!;
	console.log(`http://127.0.0.1:${(await serve(Number(port), dirs)).port}/`);
}
