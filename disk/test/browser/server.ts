// SPDX-License-Identifier: 0BSD
// The test server: it gives the sources to the browser without a build step,
// and it calls a handler for the messages of a page.

import { open, readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { stripTypeScriptTypes } from "node:module";
import { join, normalize } from "node:path";

const ROOT = join(import.meta.dirname, "../..");
const TYPES: Record<string, string> = { ".ts": "text/javascript", ".js": "text/javascript", ".mjs": "text/javascript", ".html": "text/html", ".json": "application/json", ".wasm": "application/wasm" };

/** Handle a message; the result becomes JSON, or it goes as it is if it is a Buffer. */
export type Handler = (path: string, query: URLSearchParams, body: Buffer) => unknown;

/** A part of a large file. */
export async function part(file: string, at: number, n: number): Promise<Buffer> {
	const f = await open(file), b = Buffer.allocUnsafe(n);
	try {
		for (let k = 0; k < n;) {
			const { bytesRead } = await f.read(b, k, n - k, at + k);
			if (!bytesRead) throw new Error(`${file} is too short`);
			k += bytesRead;
		}
		return b;
	} finally {
		await f.close();
	}
}

async function bodyOf(q: IncomingMessage): Promise<Buffer> {
	const parts: Buffer[] = [];
	for await (const p of q) parts.push(p as Buffer);
	return Buffer.concat(parts);
}

/** Directories outside of this project. */
const PLACES: [string, () => string][] = [
	["/unkernel/", () => process.env.UNKERNEL!], ["/dist/", () => process.env.UNKERNEL_DIST!], ["/distros/", () => join(process.env.UNKERNEL!, "vendor/build/distro")],
];

function place(path: string): string {
	for (const [prefix, dir] of PLACES) if (path.startsWith(prefix)) return join(dir(), normalize(`/${path.slice(prefix.length)}`));
	return join(ROOT, normalize(path));
}

/** Start the server on a free port of this host. */
export async function serve(handler: Handler): Promise<{ server: Server; origin: string }> {
	const cache = new Map<string, Promise<Buffer | string>>();
	const source = (path: string): Promise<Buffer | string> => {
		const file = place(path);
		return readFile(file).then((b) => (file.endsWith(".ts") ? stripTypeScriptTypes(b.toString(), { mode: "transform" }) : b));
	};
	const server = createServer(async (q, a) => {
		const url = new URL(q.url!, "http://x");
		try {
			// Isolated from other origins: the page can share memory with its workers.
			a.setHeader("Cross-Origin-Opener-Policy", "same-origin");
			a.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
			a.setHeader("Cache-Control", "no-store");
			if (url.pathname.startsWith("/api/")) {
				const r = await handler(url.pathname.slice(5), url.searchParams, await bodyOf(q));
				a.setHeader("Content-Type", Buffer.isBuffer(r) ? "application/octet-stream" : "application/json");
				a.end(Buffer.isBuffer(r) ? r : JSON.stringify(r ?? null));
				return;
			}
			if (url.pathname === "/page") {
				a.setHeader("Content-Type", "text/html");
				a.end(`<!doctype html><title>test</title><script type="module">
const q = new URLSearchParams(location.search), post = (path, body) => fetch("/api/" + path + location.search, { method: "POST", body });
if (q.has("call")) {
	// A function for a page, not for a worker: MODULE:NAME.
	const [file, name] = q.get("call").split(":");
	import("/" + file).then((m) => m[name]()).then((r) => post("pass", JSON.stringify(r)), (e) => post("fail", String(e.stack ?? e)));
} else new Worker("/" + q.get("worker") + location.search, { type: "module" }).onerror = (e) => post("error", String(e.message));
</script>`);
				return;
			}
			const range = /^bytes=(\d+)-(\d*)$/.exec(q.headers.range ?? "");
			if (url.pathname.startsWith("/distros/")) {
				const file = place(url.pathname), { size } = await stat(file), from = Number(range?.[1] ?? 0), to = Math.min(size - 1, range?.[2] ? Number(range[2]) : size - 1);
				a.setHeader("Accept-Ranges", "bytes");
				if (range) {
					a.statusCode = 206;
					a.setHeader("Content-Range", `bytes ${from}-${to}/${size}`);
				}
				a.setHeader("Content-Length", to - from + 1);
				a.end(q.method === "HEAD" ? undefined : await part(file, from, to - from + 1));
				return;
			}
			let b = cache.get(url.pathname);
			if (!b) cache.set(url.pathname, b = source(url.pathname));
			const out = await b;
			a.setHeader("Content-Type", TYPES[/\.\w+$/.exec(url.pathname)?.[0] ?? ""] ?? "application/octet-stream");
			a.end(out);
		} catch (e) {
			a.statusCode = (e as NodeJS.ErrnoException).code === "ENOENT" ? 404 : 500;
			a.end(String(e));
		}
	});
	server.keepAliveTimeout = 600000;
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	return { server, origin: `http://localhost:${(server.address() as { port: number }).port}` };
}
