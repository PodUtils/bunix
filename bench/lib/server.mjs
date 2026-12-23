// SPDX-License-Identifier: 0BSD
// The local web server. It isolates the page (COOP, COEP), it serves ranges,
// and it counts the bytes that it sends: that is the download of a visit.
import { createReadStream, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";

const TYPES = { ".html": "text/html; charset=utf-8", ".mjs": "text/javascript", ".js": "text/javascript", ".wasm": "application/wasm", ".json": "application/json" };

/**
 * The port is fixed, because the origin owns the disk of the guest: another
 * port is another origin, and an empty disk.
 */
export const PORT = Number(process.env.BENCH_PORT ?? 18473);

/** mounts: { "/sdk/<hash>/": directory or file }. A hash in the path makes a long cache life safe. */
export async function startServer(mounts) {
	const stats = { bytes: 0, requests: 0 };
	const server = createServer((req, res) => {
		const url = new URL(req.url, "http://localhost");
		const prefix = Object.keys(mounts).filter((p) => url.pathname.startsWith(p)).sort((a, b) => b.length - a.length)[0];
		const head = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp", "Cross-Origin-Resource-Policy": "same-origin" };
		const fail = (code) => {
			res.writeHead(code, head);
			res.end();
		};
		if (!prefix) return fail(404);
		const rest = normalize(decodeURIComponent(url.pathname.slice(prefix.length)));
		if (rest.startsWith("..")) return fail(404);
		const path = rest === "." || rest === "" ? mounts[prefix] : join(mounts[prefix], rest);
		let st;
		try {
			st = statSync(path);
		} catch {}
		if (!st?.isFile()) return fail(404);
		stats.requests++;
		const etag = `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
		Object.assign(head, {
			"Content-Type": TYPES[extname(path)] ?? "application/octet-stream",
			"Accept-Ranges": "bytes",
			ETag: etag,
			"Cache-Control": prefix === "/" ? "no-cache" : "public, max-age=31536000, immutable",
		});
		if (req.headers["if-none-match"] === etag) return fail(304);
		let start = 0;
		let end = st.size - 1;
		const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
		if (m && (m[1] || m[2])) {
			start = m[1] ? Number(m[1]) : Math.max(0, st.size - Number(m[2]));
			if (m[1] && m[2]) end = Math.min(end, Number(m[2]));
			if (start > end) return fail(416);
			head["Content-Range"] = `bytes ${start}-${end}/${st.size}`;
		}
		head["Content-Length"] = end - start + 1;
		res.writeHead(head["Content-Range"] ? 206 : 200, head);
		if (req.method === "HEAD") return res.end();
		createReadStream(path, { start, end })
			.on("data", (b) => (stats.bytes += b.length))
			.on("error", () => res.destroy())
			.pipe(res);
	});
	await new Promise((ok, bad) => {
		server.once("error", bad);
		server.listen(PORT, "127.0.0.1", ok);
	});
	return {
		origin: `http://127.0.0.1:${PORT}`,
		stats,
		close: () => new Promise((done) => {
			server.close(done);
			server.closeAllConnections();
		}),
	};
}
