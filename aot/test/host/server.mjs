// SPDX-License-Identifier: 0BSD
// The HTTP server of the Chromium host: the SDK sources of the checkout
// with their types stripped (no bundler), the page of the tests, the kernel
// bundle and the images with Range requests, all with the headers of a
// cross-origin isolated page.
import { createReadStream, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const TYPES = { ".ts": "text/javascript", ".mjs": "text/javascript", ".js": "text/javascript", ".html": "text/html", ".wasm": "application/wasm" };

/** files: { "/name": "/path/on/disk" }; the promise gives { url, bytes, requests, close }. */
export async function serve(src, files, port = 0) {
	const js = path.resolve(src, "js");
	const stripped = new Map();
	const stats = { bytes: 0, requests: 0, packBytes: 0, packRequests: 0 };
	const server = createServer((req, res) => {
		const url = new URL(req.url, "http://localhost");
		const name = decodeURIComponent(url.pathname);
		const pack = /^\/pack\d+\.wasm$/.test(name);
		if (pack) stats.packRequests++;
		const head = {
			"Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp",
			"Cross-Origin-Resource-Policy": "same-origin", "Accept-Ranges": "bytes", "Cache-Control": "no-cache",
			"Content-Type": TYPES[path.extname(name)] ?? "application/octet-stream",
		};
		try {
			let file = files[name];
			if (["/", "/page.mjs", "/prompt.mjs", "/golden.mjs", "/golden-worker.mjs"].includes(name)) file = path.join(here, name === "/" ? "page.html" : name.slice(1));
			if (name.startsWith("/js/")) {
				file = path.resolve(js, `.${name.slice(3)}`);
				if (!file.startsWith(js + path.sep)) throw new Error("outside of js/");
				if (file.endsWith(".ts")) {
					if (!stripped.has(file)) stripped.set(file, stripTypeScriptTypes(readFileSync(file, "utf8")));
					res.writeHead(200, head).end(stripped.get(file));
					return;
				}
			}
			if (!file) throw new Error("no such file");
			if (name === "/") head["Content-Type"] = "text/html";
			// As a page serves a file whose name has its hash: only such a
			// file keeps its machine code in the browser's cache.
			if (pack) head["Cache-Control"] = "public, max-age=31536000, immutable";
			const { size, mtimeMs } = statSync(file);
			head.ETag = `"${size}-${Math.round(mtimeMs)}"`;
			const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
			const start = range ? Number(range[1]) : 0;
			const end = range?.[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
			if (range) head["Content-Range"] = `bytes ${start}-${end}/${size}`;
			head["Content-Length"] = end - start + 1;
			res.writeHead(range ? 206 : 200, head);
			if (req.method === "HEAD") { res.end(); return; }
			stats.requests++;
			stats.bytes += end - start + 1;
			if (pack) res.once("finish", () => { stats.packBytes += end - start + 1; });
			createReadStream(file, { start, end }).pipe(res);
		} catch (e) {
			res.writeHead(404, head).end(String(e.message));
		}
	});
	await new Promise((r) => server.listen(port, "127.0.0.1", r));
	return { url: `http://127.0.0.1:${server.address().port}/`, stats, close: () => { server.closeAllConnections(); server.close(); } };
}
