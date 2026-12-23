#!/usr/bin/env node
// SPDX-License-Identifier: 0BSD
// Is a new site as good for a new user as the one that is up? Two checks
// before a deployment (compare.yml, scripts/publish-site.sh):
//
//   node scripts/compare-site.mjs speed NEW_DIR [URL] [--rounds 3] [--mbit 20] [--rtt 40] [--slack 5]
//        copies the site at URL (default: https://bunix.ajam.dev/) into
//        .work/live, serves both from this host over a slow line, in turns,
//        and compares the time from the click to the first answered command.
//        Exit 1 when the median of the new one is more than SLACK percent
//        longer.
//   node scripts/compare-site.mjs copies NEW_DIR [--count 20]
//        starts COUNT new machines. Each must run with no failed unit and
//        have a machine id of its own.
//
// CHROME names the browser. It needs playwright-core. The line is one queue
// for all answers, and each answer waits one round trip. Scripts and wasm go
// with brotli, as the public host sends them. Not in the model: TLS, HTTP/2,
// and lost packets. Both sites have the same conditions.
// Exit codes: 0 good, 1 not good, 2 the check could not run, 64 usage.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { brotliCompressSync, constants } from "node:zlib";

const { values: v, positionals: [what, newDir, url = "https://bunix.ajam.dev/"] } = parseArgs({ allowPositionals: true, options: {
	rounds: { type: "string", default: "3" }, mbit: { type: "string", default: "20" }, rtt: { type: "string", default: "40" }, slack: { type: "string", default: "5" }, count: { type: "string", default: "20" },
} });
if (!["speed", "copies"].includes(what) || !newDir || !existsSync(join(newDir, "site.json"))) {
	console.error("usage: compare-site.mjs speed NEW_DIR [URL] [--rounds N] [--mbit N] [--rtt MS] [--slack PERCENT] | copies NEW_DIR [--count N]");
	process.exit(64);
}
const root = resolve(import.meta.dirname, ".."), { chromium } = createRequire(join(root, "x.js"))("playwright-core");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".webmanifest": "application/manifest+json", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".png": "image/png" };
const PACKED = new Set([".html", ".js", ".css", ".json", ".webmanifest", ".wasm", ".svg"]);

/** The files of a site, from its own lists. */
function filesOf(site, release) {
	const files = ["index.html", "sw.js", ...site.shell.filter((f) => f !== "./")];
	if (release) for (const [d, p] of Object.entries(release.parts)) files.push(...p.files.map((f) => `c/${d}/${f}`));
	else {
		// The format before the first release manifest.
		files.push(site.kernel.url);
		for (const p of [site.image, site.golden]) if (p) for (let i = 0; i * p.part < p.size; i++) files.push(`${p.dir}/${String(i).padStart(4, "0")}`);
	}
	return [...new Set(files)];
}

async function mirror(from, to) {
	const get = async (f) => {
		for (let n = 1; ; n++) {
			try {
				const r = await fetch(new URL(f === "index.html" ? "./" : f, from));
				if (!r.ok) throw new Error(`HTTP ${r.status}`);
				return Buffer.from(await r.arrayBuffer());
			} catch (e) {
				if (n === 4) throw new Error(`${f}: ${e.message}`);
				await sleep(n * 2000);
			}
		}
	};
	const site = JSON.parse(await get("site.json")), release = site.release ? JSON.parse(await get(`c/${site.release}/release.json`)) : null, list = filesOf(site, release);
	rmSync(to, { recursive: true, force: true });
	await Promise.all(Array.from({ length: 8 }, async () => {
		for (let f; (f = list.pop());) {
			mkdirSync(dirname(join(to, f)), { recursive: true });
			writeFileSync(join(to, f), await get(f));
		}
	}));
}

/** One line for all answers: `perMs` bytes in a millisecond, 0 without a limit. */
function serve(dir, perMs, rtt) {
	const packed = new Map(), count = { bytes: 0 };
	let free = 0;
	const server = createServer(async (q, a) => {
		let path = decodeURIComponent(new URL(q.url, "http://x").pathname);
		if (path.endsWith("/")) path += "index.html";
		const file = join(dir, path), ext = extname(file), head = { "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp", "cross-origin-resource-policy": "same-origin" };
		await sleep(rtt);
		if (path.includes("..") || !existsSync(file) || !statSync(file).isFile()) return void a.writeHead(404, head).end();
		let body = packed.get(file);
		if (!body) {
			body = readFileSync(file);
			if (PACKED.has(ext) && /\bbr\b/.test(q.headers["accept-encoding"] ?? "")) {
				body = brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 5, [constants.BROTLI_PARAM_SIZE_HINT]: body.length } });
				packed.set(file, body);
			}
		}
		if (packed.has(file)) head["content-encoding"] = "br";
		a.writeHead(200, { ...head, "content-type": TYPES[ext] ?? "application/octet-stream", "content-length": body.length, "cache-control": /^\/[a-z]\/[0-9a-f]+\//.test(path) ? "public, max-age=31536000, immutable" : "no-cache" });
		for (let i = 0; i < body.length && !a.destroyed; i += 16384) {
			const part = body.subarray(i, i + 16384);
			if (perMs) {
				free = Math.max(free, performance.now()) + part.length / perMs;
				const wait = free - performance.now();
				if (wait > 1) await sleep(wait);
			}
			count.bytes += part.length;
			if (!a.write(part)) await new Promise((r) => a.once("drain", r).once("close", r));
		}
		a.end();
	});
	return new Promise((r) => server.listen(0, "127.0.0.1", () => r({ url: `http://localhost:${server.address().port}/`, count, stop: () => { server.closeAllConnections(); server.close(); } })));
}

const TEXT = `(() => { const b = globalThis.bunix?.screen?.term.buffer.active; let t = ""; for (let i = 0; b && i < b.length; i++) t += (b.getLine(i)?.translateToString(true) ?? "") + "\\n"; return t.trimEnd(); })()`;

/** A new user with a new profile: the click, the prompt, and what `then` does. */
async function user(site, then) {
	const profile = mkdtempSync(join(tmpdir(), "compare-"));
	const ctx = await chromium.launchPersistentContext(profile, { headless: true, viewport: { width: 1000, height: 700 }, executablePath: process.env.CHROME, args: ["--no-sandbox"] });
	try {
		const p = ctx.pages()[0] ?? await ctx.newPage();
		await p.goto(site.url, { timeout: 120_000 });
		await p.waitForFunction("document.body.dataset.view === 'front'", null, { timeout: 120_000 });
		await sleep(500);
		const t0 = performance.now(), b0 = site.count.bytes;
		await p.click("#start");
		await p.waitForFunction(`document.body.dataset.view === "problem" || document.body.dataset.view === "machine" && /[$#] ?$/.test(${TEXT})`, null, { timeout: 600_000, polling: 50 });
		if (await p.evaluate("document.body.dataset.view") === "problem") throw new Error(`the page shows a problem: ${await p.textContent("#problem")}`);
		return await then(p, t0, b0);
	} finally {
		await ctx.close();
		rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
	}
}

const median = (a) => a.toSorted((x, y) => x - y)[Math.floor(a.length / 2)];

async function speed() {
	const live = join(root, ".work/live");
	console.log(`compare-site: copying ${url}`);
	await mirror(url, live);
	const sites = { live: { dir: live }, new: { dir: resolve(newDir) } };
	for (const s of Object.values(sites)) s.runs = [];
	for (let i = 0; i < Number(v.rounds); i++) for (const name of i % 2 ? ["new", "live"] : ["live", "new"]) {
		const s = sites[name], server = await serve(s.dir, Number(v.mbit) * 125, Number(v.rtt));
		try {
			const r = await user(server, async (p, t0, b0) => {
				await p.click("#term");
				await p.keyboard.type("uname -m; echo Z$((7*6))Z\n");
				await p.waitForFunction(`/aarch64\\s+Z42Z/.test(${TEXT})`, null, { timeout: 120_000, polling: 50 });
				return { s: (performance.now() - t0) / 1000, mb: (server.count.bytes - b0) / 1e6 };
			});
			s.runs.push(r);
			console.log(`compare-site: round ${i + 1}, ${name}: ${r.s.toFixed(1)} s, ${r.mb.toFixed(1)} MB`);
		} finally {
			server.stop();
		}
	}
	const at = (n, k) => median(sites[n].runs.map((r) => r[k])), more = (at("new", "s") / at("live", "s") - 1) * 100;
	console.log(`compare-site: click to the first answered command at ${v.mbit} Mbit/s, ${v.rtt} ms: live ${at("live", "s").toFixed(1)} s and ${at("live", "mb").toFixed(1)} MB, new ${at("new", "s").toFixed(1)} s and ${at("new", "mb").toFixed(1)} MB (${more >= 0 ? "+" : ""}${more.toFixed(0)}%)`);
	return more <= Number(v.slack);
}

async function copies() {
	const server = await serve(resolve(newDir), 0, 0), ids = new Set();
	let bad = 0;
	try {
		for (let i = 1; i <= Number(v.count); i++) {
			const r = await user(server, (p) => p.evaluate(async () => {
				const m = globalThis.bunix.session.machine;
				await m.ready;
				const x = await m.exec({ file: "/bin/bash", args: ["-c", "systemctl is-system-running --wait; systemctl --failed --no-legend --plain; cat /etc/machine-id"], user: "root", timeout: 120_000 });
				return { how: globalThis.bunix.session.how, out: x.stdout.trim().split("\n") };
			}));
			const id = r.out.at(-1), good = r.out[0] === "running" && r.out.length === 2 && /^[0-9a-f]{32}$/.test(id) && !ids.has(id) && r.how === "source";
			ids.add(id);
			if (!good) bad++;
			if (!good || i % 5 === 0) console.log(`compare-site: copy ${i}: ${good ? "good" : `NOT GOOD: ${r.how}: ${r.out.join(" | ")}`}`);
		}
	} finally {
		server.stop();
	}
	console.log(`compare-site: ${v.count} new machines, ${bad} not good`);
	return !bad;
}

try {
	process.exit(await (what === "speed" ? speed : copies)() ? 0 : 1);
} catch (e) {
	console.error(`compare-site: ${e.stack}`);
	process.exit(2);
}
