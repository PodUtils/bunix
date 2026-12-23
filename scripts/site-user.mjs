// SPDX-License-Identifier: 0BSD
// For the checks before a deployment (compare-site.mjs, update-site.mjs): a
// copy of a public site, a server with a slow line, and a user in a browser
// that knows nothing of the inner parts of the page.
// CHROME names the browser. It needs playwright-core.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { brotliCompressSync, constants } from "node:zlib";
import { HEADERS } from "../deploy/content.mjs";

export const root = resolve(import.meta.dirname, ".."), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const { chromium } = createRequire(join(root, "x.js"))("playwright-core");
const POLICY = /Content-Security-Policy: (.*)/.exec(HEADERS)[1];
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

export async function mirror(from, to) {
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
	// The pages of the versions before it, and the list of all.
	const listed = await get("releases.json").then(JSON.parse, () => null);
	for (const v of listed?.versions?.slice(1) ?? []) {
		const at = `v/${v.build}/`, shell = JSON.parse(await get(`${at}site.json`)).shell;
		list.push(`${at}index.html`, ...shell.filter((f) => f !== "./" && !f.startsWith("c/")).map((f) => at + f));
	}
	if (listed) list.push("releases.json");
	rmSync(to, { recursive: true, force: true });
	await Promise.all(Array.from({ length: 8 }, async () => {
		for (let f; (f = list.pop());) {
			mkdirSync(dirname(join(to, f)), { recursive: true });
			writeFileSync(join(to, f), await get(f));
		}
	}));
}

/** One line for all answers: `perMs` bytes in a millisecond, 0 without a limit. `change` puts another site at the same address. */
export function serve(dir, perMs = 0, rtt = 0) {
	const packed = new Map(), count = { bytes: 0 };
	let free = 0, at = dir;
	const server = createServer(async (q, a) => {
		let path = decodeURIComponent(new URL(q.url, "http://x").pathname);
		// The page of an old version has the common content (deploy/content.mjs, REDIRECTS and HEADERS).
		const old = path.startsWith("/v/");
		path = path.replace(/^\/v\/[0-9a-f]{12}(?=\/(?:c\/|r\/|relay\.json$))/, "");
		if (path.endsWith("/")) path += "index.html";
		// `dir` can be a list: the first directory that has the file gives it.
		const file = [at].flat().map((d) => join(d, path)).find((f) => existsSync(f)) ?? join([at].flat()[0], path), ext = extname(file), head = { "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp", "cross-origin-resource-policy": "same-origin" };
		if (old) head["content-security-policy"] = POLICY;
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
			if (!a.write(part)) await new Promise((r) => {
				const go = () => { a.off("drain", go).off("close", go); r(); };
				a.on("drain", go).on("close", go);
			});
		}
		a.end();
	});
	return new Promise((r) => server.listen(0, "127.0.0.1", () => r({ url: `http://localhost:${server.address().port}/`, count, change: (to) => { at = to; }, stop: () => { server.closeAllConnections(); server.close(); } })));
}

export const TEXT = `(() => { const b = globalThis.bunix?.screen?.term.buffer.active; let t = ""; for (let i = 0; b && i < b.length; i++) t += (b.getLine(i)?.translateToString(true) ?? "") + "\\n"; return t.trimEnd(); })()`;

const AT_PROMPT = `document.body?.dataset.view === "problem" || document.body.dataset.view === "machine" && /[$#] ?$/.test(${TEXT})`;

/** Wait until an expression is true in the page. waitForFunction() needs eval(), which the page can forbid. */
export async function until(p, expression, ms) {
	for (const end = Date.now() + ms; ; await sleep(50)) {
		// While the page loads again, there is nobody to ask.
		const v = await p.evaluate(expression).catch((e) => { if (/navigation|destroyed|not found/i.test(e.message)) return false; throw e; });
		if (v) return v;
		if (Date.now() > end) throw new Error(`waited ${ms / 1000} s for ${expression.slice(0, 80)}. The page: ${await p.evaluate("document.body?.innerText.trim().slice(0, 500)").catch(() => "?")}`);
	}
}

/** A browser with the profile in `profile`, on the page of `site`. */
export async function browser(site, profile, then) {
	const ctx = await chromium.launchPersistentContext(profile, { headless: true, viewport: { width: 1000, height: 700 }, executablePath: process.env.CHROME, args: ["--no-sandbox"] });
	try {
		const p = ctx.pages()[0] ?? await ctx.newPage(), t0 = performance.now();
		await p.goto(site.url, { timeout: 120_000 });
		return await then(p, t0);
	} finally {
		await ctx.close();
	}
}
export async function prompt(p) {
	await until(p, AT_PROMPT, 600_000);
	if (await p.evaluate("document.body.dataset.view") === "problem") throw new Error(`the page shows a problem: ${(await p.evaluate("document.getElementById('problem').innerText")).replace(/\\s+/g, " ")}`);
}
/** Type a command as a user does, and wait for text that only its answer has. */
export async function type(p, command, answer) {
	await p.click("#term");
	await p.keyboard.type(`${command}\n`);
	await until(p, `${answer}.test(${TEXT})`, 120_000);
}
export const newProfile = () => mkdtempSync(join(tmpdir(), "compare-")), drop = (d) => rmSync(d, { recursive: true, force: true, maxRetries: 5 });

/** The page for a new user: setup, or the one button of the sites before it. */
export const FIRST = "['front', 'setup'].includes(document.body.dataset.view) && !!document.querySelector('#start, #setup button.main')";
/** Get a first machine as a new user does: with the main button only. */
export async function firstMachine(p) {
	if (await p.evaluate("document.body.dataset.view") === "front") return p.click("#start");
	await p.click("#setup button.main");
	await p.waitForFunction("document.getElementById('setup').dataset.page === 'ready' || document.body.dataset.view === 'problem' || !!document.querySelector('.trouble:not([hidden]) button')", null, { timeout: 1_200_000 });
	if (await p.evaluate("document.getElementById('setup').dataset.page") !== "ready") throw new Error(`setup did not reach its end: ${await p.evaluate("document.body.innerText.slice(0, 2000)")}`);
	await p.click("#setup button.main");
}

/** A new user with a new profile: the click, the prompt, and what `then` does. */
export async function user(site, then, profile = newProfile(), keep = false) {
	try {
		return await browser(site, profile, async (p) => {
			await until(p, FIRST, 120_000);
			await sleep(500);
			const t0 = performance.now(), b0 = site.count.bytes;
			await firstMachine(p);
			await prompt(p);
			return await then(p, t0, b0);
		});
	} finally {
		if (!keep) drop(profile);
	}
}
