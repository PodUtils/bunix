// SPDX-License-Identifier: 0BSD
// Chromium for the bench: the page server, and the CPU time and the memory
// of each process of the browser, from /proc.

import { build } from "esbuild";
import { createReadStream, readdirSync, readFileSync, statSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "playwright";

const here = path.dirname(fileURLToPath(import.meta.url));

export interface Process {
	pid: number;
	kind: string;
	cpu: number;
	rssMiB: number;
}

/** The processes below `root`, `root` first. */
export function processes(root: number): Process[] {
	const children = new Map<number, number[]>(), cpu = new Map<number, number>();
	for (const name of readdirSync("/proc")) {
		if (!/^\d+$/.test(name)) continue;
		try {
			const stat = readFileSync(`/proc/${name}/stat`, "latin1"), f = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
			children.set(Number(f[1]), [...(children.get(Number(f[1])) ?? []), Number(name)]);
			cpu.set(Number(name), (Number(f[11]) + Number(f[12])) / 100);
		} catch { /* It ended. */ }
	}
	const list: Process[] = [], walk = (pid: number) => {
		try {
			const line = readFileSync(`/proc/${pid}/cmdline`, "latin1");
			const kind = /network\.mojom/.test(line) ? "network" : /--type=([a-z-]+)/.exec(line)?.[1] ?? (/chrome/.test(line.split("\0")[0]!) ? "main" : "node");
			const rss = /VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, "latin1"))?.[1];
			list.push({ pid, kind, cpu: cpu.get(pid) ?? 0, rssMiB: Number(rss ?? 0) / 1024 });
		} catch { /* It ended. */ }
		for (const child of children.get(pid) ?? []) walk(child);
	};
	walk(root);
	return list;
}

export interface Memory {
	heapMiB: number;
	buffersMiB: number;
	rendererMiB: number;
	networkMiB: number;
}

export interface Browser {
	page: Page;
	/** CPU seconds by kind of process. */
	cpu(): Record<string, number>;
	/** The heap and the buffers of the page, and the resident memory of the two processes that carry its bytes. */
	memory(): Promise<Memory>;
	close(): Promise<void>;
}

const HEADERS = { "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp", "cache-control": "no-store" };
const TYPES: Record<string, string> = { ".mjs": "text/javascript", ".wasm": "application/wasm" };

/** The page of the bench on localhost, with the unkernel package and the images of `distros`. */
export async function browser(distros: string, log: boolean, args: string[] = []): Promise<Browser> {
	const packed = path.join(here, "../../node_modules/unkernel/dist");
	const { outputFiles } = await build({
		entryPoints: [path.join(here, "page.ts")], bundle: true, format: "esm", write: false, target: "es2024",
		plugins: [{ name: "unkernel", setup: (b) => b.onResolve({ filter: /^unkernel/ }, () => ({ path: "/unkernel/web.mjs", external: true })) }],
	});
	const server = http.createServer((q, r) => {
		const name = new URL(q.url!, "http://x").pathname;
		if (name === "/") return void r.writeHead(200, { ...HEADERS, "content-type": "text/html" }).end("<!doctype html><script type=module src=/page.js></script>");
		if (name === "/page.js") return void r.writeHead(200, { ...HEADERS, "content-type": "text/javascript" }).end(outputFiles[0]!.contents);
		const file = path.join(name.startsWith("/unkernel/") ? packed : distros, path.normalize(name.replace(/^\/[^/]+/, "")));
		const found = statSync(file, { throwIfNoEntry: false });
		if (!found?.isFile()) return void r.writeHead(404, HEADERS).end();
		const { size } = found;
		const range = /^bytes=(\d+)-(\d*)$/.exec(q.headers.range ?? "");
		const start = Number(range?.[1] ?? 0), end = Math.min(Number(range?.[2] || size - 1), size - 1);
		r.writeHead(range ? 206 : 200, {
			...HEADERS, "content-type": TYPES[path.extname(file)] ?? "application/octet-stream", "content-length": end - start + 1, "accept-ranges": "bytes",
			...(range && { "content-range": `bytes ${start}-${end}/${size}` }),
		});
		createReadStream(file, { start, end }).pipe(r);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const chrome = await chromium.launch({ channel: "chromium", headless: true, args });
	const page = await chrome.newPage();
	page.on("console", (m) => { if (log) console.error(`page: ${m.text().replace(/token=[\w.-]+/g, "token=...")}`); });
	page.on("pageerror", (e) => console.error(`page: ${e.message}`));
	await page.goto(`http://localhost:${(server.address() as AddressInfo).port}/`);
	await page.waitForFunction(() => "bench" in globalThis);
	const cdp = await page.context().newCDPSession(page);
	// The servers of the bench are children of this process too.
	const tree = () => processes(process.pid).filter((p) => p.kind !== "node");
	return {
		page,
		cpu() {
			const sum: Record<string, number> = {};
			for (const p of tree()) sum[p.kind] = (sum[p.kind] ?? 0) + p.cpu;
			return sum;
		},
		async memory() {
			const heap = await cdp.send("Runtime.getHeapUsage") as { usedSize: number; backingStorageSize?: number }, list = tree();
			const most = (kind: string) => Math.round(Math.max(0, ...list.filter((p) => p.kind === kind).map((p) => p.rssMiB)));
			const mib = (n: number) => Math.round(n / 2 ** 20 * 10) / 10;
			return { heapMiB: mib(heap.usedSize), buffersMiB: mib(heap.backingStorageSize ?? 0), rendererMiB: most("renderer"), networkMiB: most("network") };
		},
		async close() {
			await chrome.close();
			server.close();
		},
	};
}
