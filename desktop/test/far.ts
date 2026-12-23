// SPDX-License-Identifier: 0BSD
// The far end of the tests of real work: a web server on this host with the
// files of material.py, which keeps what the pages report. The guest reaches
// it through a relay (net/bench/hosts.ts) on the same host.
//   node test/far.ts PORT DIR     alone, for a look by hand

import { spawn, type ChildProcess } from "node:child_process";
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { networkInterfaces } from "node:os";
import { join, normalize } from "node:path";

const TYPES: Record<string, string> = { html: "text/html; charset=utf-8", css: "text/css", js: "text/javascript", png: "image/png", jpg: "image/jpeg", webm: "video/webm", json: "application/json", tgz: "application/octet-stream" };

export interface Report {
	/** Date.now() of this host. */
	at: number;
	path: string;
	q: Record<string, string>;
}

export class Far {
	reports: Report[] = [];
	/** Files that were read to their end. */
	served: string[] = [];
	#server: Server;
	#relay: ChildProcess;
	readonly port: number;
	/** The address of this host for the guest. */
	readonly host = Object.values(networkInterfaces()).flat().find((a) => a && a.family === "IPv4" && !a.internal)!.address;

	constructor(port: number, dir: string) {
		this.port = port;
		this.#server = createServer((req, res) => {
			const u = new URL(req.url!, "http://x"), path = normalize(decodeURIComponent(u.pathname));
			if (["/done", "/video", "/speed", "/form"].includes(path)) {
				req.resume();
				this.reports.push({ at: Date.now(), path, q: Object.fromEntries(u.searchParams) });
				return void res.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>sent</title><h1>Sent</h1>");
			}
			let file = join(dir, path);
			if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
			if (!existsSync(file)) return void res.writeHead(404).end("not found");
			const size = statSync(file).size, m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
			const from = m ? Number(m[1]) : 0, to = m?.[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
			res.writeHead(m ? 206 : 200, { "content-type": TYPES[file.split(".").pop()!] ?? "application/octet-stream", "content-length": to - from + 1, "accept-ranges": "bytes", ...(m ? { "content-range": `bytes ${from}-${to}/${size}` } : {}) });
			createReadStream(file, { start: from, end: to }).pipe(res).on("finish", () => this.served.push(path));
		});
		this.#server.listen(port, "0.0.0.0");
		this.#relay = spawn(process.execPath, [join(import.meta.dirname, "../../net/bench/hosts.ts"), "whole", String(port + 1)], { stdio: ["pipe", "inherit", "inherit"] });
	}

	/** For the page: the relay. */
	get relay(): string {
		return `ws://127.0.0.1:${this.port + 1}/`;
	}

	/** For programs of the guest. */
	url(path: string): string {
		return `http://${this.host}:${this.port}${path}`;
	}

	/** Wait for a report that came after `since`. */
	async report(path: string, since: number, timeoutMs = 120_000): Promise<Report> {
		for (const end = Date.now() + timeoutMs; ;) {
			const r = this.reports.find((x) => x.path === path && x.at >= since);
			if (r) return r;
			if (Date.now() > end) throw new Error(`no report ${path}`);
			await new Promise((r) => setTimeout(r, 20));
		}
	}

	close(): void {
		this.#relay.stdin!.end();
		this.#server.closeAllConnections();
		this.#server.close();
	}
}

if (process.argv[1] === import.meta.filename) {
	const f = new Far(Number(process.argv[2]), process.argv[3]!);
	console.log(f.url("/"), f.relay);
}
