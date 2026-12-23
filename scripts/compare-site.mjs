#!/usr/bin/env node
// SPDX-License-Identifier: 0BSD
// Is a new site as good for its users as the one that is up? The checks
// before a deployment (compare.yml, scripts/publish-site.sh):
//
//   node scripts/compare-site.mjs later NEW_DIR [URL] [--rounds 5]
//        copies the site at URL (default: https://bunix.ajam.dev/) into
//        .work/live. In turns on both: a new user works, waits, and closes the
//        browser; then the time of the next visit from the address to an
//        answered command. Exit 1 when the new site goes on from the saved
//        memory less often, is more than 10 percent and 0.3 s slower in the
//        median, or loses a file.
//   node scripts/compare-site.mjs copies NEW_DIR [--count 20]
//        starts COUNT new machines. Each must run with no failed unit and
//        have a machine id of its own.
//   node scripts/compare-site.mjs speed NEW_DIR [URL] [--rounds 3] [--mbit 20] [--rtt 40]
//        the first visit on a slow line, for information: the time from the
//        click to the first answered command, and the bytes. It never fails
//        because of its numbers.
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
	rounds: { type: "string" }, mbit: { type: "string", default: "20" }, rtt: { type: "string", default: "40" }, count: { type: "string", default: "20" },
} });
if (!["later", "speed", "copies"].includes(what) || !newDir || !existsSync(join(newDir, "site.json"))) {
	console.error("usage: compare-site.mjs later NEW_DIR [URL] [--rounds N] | copies NEW_DIR [--count N] | speed NEW_DIR [URL] [--rounds N] [--mbit N] [--rtt MS]");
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

const AT_PROMPT = `document.body.dataset.view === "problem" || document.body.dataset.view === "machine" && /[$#] ?$/.test(${TEXT})`;

/** A browser with the profile in `profile`, on the page of `site`. */
async function browser(site, profile, then) {
	const ctx = await chromium.launchPersistentContext(profile, { headless: true, bypassCSP: true, viewport: { width: 1000, height: 700 }, executablePath: process.env.CHROME, args: ["--no-sandbox"] });
	try {
		const p = ctx.pages()[0] ?? await ctx.newPage(), t0 = performance.now();
		await p.goto(site.url, { timeout: 120_000 });
		return await then(p, t0);
	} finally {
		await ctx.close();
	}
}
async function prompt(p) {
	await p.waitForFunction(AT_PROMPT, null, { timeout: 600_000, polling: 50 });
	if (await p.evaluate("document.body.dataset.view") === "problem") throw new Error(`the page shows a problem: ${await p.textContent("#problem")}`);
}
/** Type a command as a user does, and wait for text that only its answer has. */
async function type(p, command, answer) {
	await p.click("#term");
	await p.keyboard.type(`${command}\n`);
	await p.waitForFunction(`${answer}.test(${TEXT})`, null, { timeout: 120_000, polling: 50 });
}
const newProfile = () => mkdtempSync(join(tmpdir(), "compare-")), drop = (d) => rmSync(d, { recursive: true, force: true, maxRetries: 5 });

/** A new user with a new profile: the click, the prompt, and what `then` does. */
async function user(site, then, profile = newProfile(), keep = false) {
	try {
		return await browser(site, profile, async (p) => {
			await p.waitForFunction("document.body.dataset.view === 'front'", null, { timeout: 120_000 });
			await sleep(500);
			const t0 = performance.now(), b0 = site.count.bytes;
			await p.click("#start");
			await prompt(p);
			return await then(p, t0, b0);
		});
	} finally {
		if (!keep) drop(profile);
	}
}

const median = (a) => a.toSorted((x, y) => x - y)[Math.floor(a.length / 2)];

/** Run `one` on both sites in turns. */
async function inTurns(rounds, mbit, rtt, one) {
	const live = join(root, ".work/live"), sites = { live: { dir: live, runs: [] }, new: { dir: resolve(newDir), runs: [] } };
	console.log(`compare-site: copying ${url}`);
	await mirror(url, live);
	for (let i = 0; i < rounds; i++) for (const name of i % 2 ? ["new", "live"] : ["live", "new"]) {
		const server = await serve(sites[name].dir, mbit * 125, rtt);
		try {
			const r = await one(server, i);
			sites[name].runs.push(r);
			console.log(`compare-site: round ${i + 1}, ${name}: ${JSON.stringify(r)}`);
		} finally {
			server.stop();
		}
	}
	return [sites.live.runs, sites.new.runs];
}

async function speed() {
	const mbit = Number(v.mbit), rtt = Number(v.rtt);
	const runs = await inTurns(Number(v.rounds ?? 3), mbit, rtt, (server) => user(server, async (p, t0, b0) => {
		await type(p, "uname -m; echo Z$((7*6))Z", "/aarch64\\s+Z42Z/");
		return { s: Number(((performance.now() - t0) / 1000).toFixed(1)), mb: Number(((server.count.bytes - b0) / 1e6).toFixed(1)) };
	}));
	const [live, fresh] = runs.map((r) => `${median(r.map((x) => x.s))} s and ${median(r.map((x) => x.mb))} MB`);
	console.log(`compare-site: first visit at ${mbit} Mbit/s, ${rtt} ms, click to the first answered command: live ${live}, new ${fresh}`);
	return true;
}

/** The time that the machine must be quiet before the page saves it, and some more. */
const QUIET_MS = 50_000;

async function later() {
	const [live, fresh] = await inTurns(Number(v.rounds ?? 5), 0, 0, async (server, i) => {
		const profile = newProfile();
		try {
			await user(server, async (p) => {
				await type(p, `KEEP=memory; echo kept-$((${i} + 100)) >~/note; sync; echo Z$((7*6))Z`, "/Z42Z/");
				await sleep(QUIET_MS);
			}, profile, true);
			return await browser(server, profile, async (p, t0) => {
				await prompt(p);
				await type(p, "echo V${KEEP}V; cat ~/note; echo Y$((7*6))Y", "/Y42Y/");
				const s = Number(((performance.now() - t0) / 1000).toFixed(2)), text = await p.evaluate(TEXT);
				return { s, how: await p.evaluate("bunix.session?.how + (bunix.session?.why ? `: ${typeof bunix.session.why === 'string' ? bunix.session.why : JSON.stringify(bunix.session.why)}` : '')"), wentOn: /VmemoryV/.test(text), kept: text.includes(`kept-${i + 100}`) };
			});
		} finally {
			drop(profile);
		}
	});
	const s = (r) => median(r.map((x) => x.s)), on = (r) => r.filter((x) => x.wentOn).length, kept = (r) => r.filter((x) => x.kept).length;
	console.log(`compare-site: next visit, address to an answered command: live ${s(live)} s (went on ${on(live)} of ${live.length}, file kept ${kept(live)}), new ${s(fresh)} s (went on ${on(fresh)} of ${fresh.length}, file kept ${kept(fresh)})`);
	return kept(fresh) === fresh.length && on(fresh) >= on(live) && !(s(fresh) > s(live) * 1.1 && s(fresh) > s(live) + 0.3);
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
	process.exit(await ({ later, speed, copies })[what]() ? 0 : 1);
} catch (e) {
	console.error(`compare-site: ${e.stack}`);
	process.exit(2);
}
