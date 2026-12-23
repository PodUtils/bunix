// SPDX-License-Identifier: 0BSD
// What a first visit downloads, and how long it takes on lines of different
// speed. A plain host sends the files as they are; most hosts send scripts
// and wasm with gzip or brotli.   node test/sizes.ts [MBIT...]

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";
import { Chrome, profile, PROMPT, Tab, TestSite } from "./site.ts";
import { need } from "./chrome.ts";

const out = need("OUT"), mb = (n: number) => (n / 1e6).toFixed(2).padStart(8);
const page = `p/${(JSON.parse(readFileSync(join(out, "site.json"), "utf8")) as { build: string }).build}`;
const quiet = "globalThis.bunixTest = { session: { background: false } };", cold = "globalThis.bunixTest = { session: { background: false, cold: true } };";

async function visit(init: string, mbit = 0): Promise<{ sent: Map<string, number>; ready: number; prompt: number }> {
	const s = await new TestSite(mbit ? { rate: mbit * 125_000 } : {}).start(), dir = profile(`sizes-${process.pid}`), b = await Chrome.launch(dir);
	try {
		const t = await Tab.open(b, s, init);
		await t.waitView("front", 300_000);
		const t0 = Date.now();
		await t.p.click("#start");
		const r = await t.waitRunning(600_000);
		await t.waitText(PROMPT, 600_000);
		return { sent: new Map(s.sent), ready: r.readyMs, prompt: Date.now() - t0 };
	} finally {
		await b.close();
		await s.stop();
	}
}

if (process.argv.length === 2) {
	const g = await visit(quiet), c = await visit(cold);
	const sum = (m: Map<string, number>, re: RegExp) => [...m].filter(([p]) => re.test(p)).reduce((n, [, b]) => n + b, 0);
	const small = ["index.html", "sw.js", "site.json", "manifest.webmanifest", ...readdirSync(join(out, page)).map((f) => `${page}/${f}`)].map((f) => readFileSync(join(out, f)));
	const br = (b: Buffer, q: number) => brotliCompressSync(b, { params: { [constants.BROTLI_PARAM_QUALITY]: q, [constants.BROTLI_PARAM_SIZE_HINT]: b.length } }).length;
	const kernel = readFileSync(join(out, (JSON.parse(readFileSync(join(out, "site.json"), "utf8")) as { kernel: { url: string } }).kernel.url));
	const rows: [string, number, number, number][] = [
		["page and scripts", small.reduce((n, b) => n + b.length, 0), small.reduce((n, b) => n + gzipSync(b).length, 0), small.reduce((n, b) => n + br(b, 11), 0)],
		["kernel", kernel.length, gzipSync(kernel, { level: 9 }).length, br(kernel, 11)],
	];
	const golden = sum(g.sent, /^\/g\//), first = sum(g.sent, /^\/i\//), boot = sum(c.sent, /^\/i\//);
	console.log("MB                                 plain     gzip   brotli");
	for (const [n, a, z, q] of rows) console.log(`${n.padEnd(30)} ${mb(a)} ${mb(z)} ${mb(q)}`);
	console.log(`${"golden machine (packed)".padEnd(30)} ${mb(golden)} ${mb(golden)} ${mb(golden)}`);
	console.log(`${"image, to the prompt".padEnd(30)} ${mb(first)} ${mb(first)} ${mb(first)}`);
	const total = [1, 2, 3].map((i) => rows.reduce((n, r) => n + (r[i] as number), 0) + golden + first);
	console.log(`${"first visit to the prompt".padEnd(30)} ${total.map(mb).join(" ")}`);
	console.log(`${"a cold first visit, image part".padEnd(30)} ${mb(boot)}`);
	const image = readdirSync(join(out, "i")).reduce((n, d) => n + readdirSync(join(out, "i", d)).reduce((k, f) => k + statSync(join(out, "i", d, f)).size, 0), 0);
	console.log(`${"the whole image, in background".padEnd(30)} ${mb(image)}`);
	console.log(`click to prompt on this machine: ${g.prompt} ms with the golden machine, ${c.prompt} ms cold`);
} else for (const mbit of process.argv.slice(2).map(Number)) {
	const g = await visit(quiet, mbit), c = await visit(cold, mbit);
	console.log(`${mbit} Mbit/s: click to prompt ${(g.prompt / 1000).toFixed(1)} s with the golden machine, ${(c.prompt / 1000).toFixed(1)} s cold`);
}
