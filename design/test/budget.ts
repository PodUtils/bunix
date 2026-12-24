// SPDX-License-Identifier: 0BSD
// The limits of the look, in a real browser. Each number here is a promise
// to a weak PC. The scene beside the text will have its own limits again:
// 20 KB with all that belongs to it, no pictures at rest, and nothing that
// stays when Linux has the window.
//
//   CHROME=... node design/test/budget.ts [--shots DIR]
//
//   --shots DIR   also a picture of each page

import { movement } from "./movement.ts";
import { exercise } from "./lifecycle.ts";
import { firstPaint, sizes as pictureSizes } from "./performance.ts";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { brotliCompressSync } from "node:zlib";
import { chromium, type Page } from "playwright-core";

/** Bytes after compression. */
const STYLE = 7_000, FONTS = 60_000;
/** The way of a layout that moves while the page loads (CLS). */
const SHIFT = .02;

const root = join(import.meta.dirname, "../.."), args = process.argv.slice(2), shots = args.includes("--shots") ? args[args.indexOf("--shots") + 1]! : null;
let failed = 0;
const say = (ok: boolean, what: string) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed++; };

const dir = mkdtempSync(join(tmpdir(), "bunix-design-")), esbuild = join(root, "node_modules/.bin/esbuild"), run = (cmd: string, a: string[]) => execFileSync(cmd, a, { cwd: root, stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, ESBUILD: esbuild } });
run("sh", ["design/demo/build.sh", dir]);
pictureSizes(dir);
const packed = (f: string | Buffer) => brotliCompressSync(typeof f === "string" ? readFileSync(join(dir, f)) : f).length;
say(packed("bunix.css") <= STYLE, `the style sheet: ${packed("bunix.css")} bytes compressed (at most ${STYLE})`);
const fonts = readdirSync(dir).filter((f) => f.endsWith(".woff2")).reduce((n, f) => n + readFileSync(join(dir, f)).length, 0);
say(fonts <= FONTS, `the fonts: ${fonts} bytes (at most ${FONTS})`);

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".webp": "image/webp", ".woff2": "font/woff2" };
/** The letters come after the first picture, as on a slow line: only then a page can jump. */
const LATE_MS = 300;
const server = createServer(async (q, r) => {
	if (q.url!.endsWith(".woff2")) await new Promise((go) => setTimeout(go, LATE_MS));
	const p = new URL(q.url!, "http://x").pathname, f = p === "/" ? "index.html" : p.slice(1);
	try {
		const b = readFileSync(join(dir, f.replaceAll("..", "")));
		r.writeHead(200, { "content-type": TYPES[extname(f)] ?? "application/octet-stream", "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" }).end(b);
	} catch { r.writeHead(404).end(); }
}).listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const at = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
const browser = await chromium.launch({ executablePath: process.env.CHROME! });
await firstPaint(browser, at);
await exercise(browser, at);
await movement(browser, at);
async function open(query: string, size = { width: 1366, height: 768 }): Promise<Page> {
	const p = await browser.newPage({ viewport: size });
	p.on("pageerror", (e) => say(false, `${query}: ${e}`));
	p.on("console", (m) => { if (m.type() === "error") say(false, `${query}: ${m.text()}`); });
	await p.addInitScript(() => { const w = globalThis as unknown as { shift: number }; w.shift = 0; new PerformanceObserver((l) => { for (const e of l.getEntries() as unknown as { value: number }[]) w.shift += e.value; }).observe({ type: "layout-shift", buffered: true }); });
	await p.goto(`${at}?${query}`);
	await p.waitForFunction(() => "ready" in globalThis, null, { timeout: 30_000 });
	return p;
}

for (const q of ["view=welcome", "view=system", "view=features", "view=progress&p=0.4", "view=problem"]) {
	const p = await open(q);
	await p.waitForTimeout(1500);
	const shift = await p.evaluate(() => (globalThis as unknown as { shift: number }).shift);
	say(shift <= SHIFT, `${q}: the layout moves by ${shift.toFixed(3)} (at most ${SHIFT})`);
	await p.close();
}
const sizes = [[360, 740, 1], [390, 844, 1], [768, 1024, 1], [1024, 768, 1.25],
	[1366, 768, 1], [1536, 864, 1.25], [1920, 1080, 1], [2560, 1440, 1]] as const;
const views = ["welcome", "system", "use", "features", "pc", "summary", "progress&p=.4", "ready", "home&life=asleep", "other", "off", "problem", "machine"];
for (const [width, height, scale] of sizes) for (const theme of ["light", "dark"] as const) {
	const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale, colorScheme: theme });
	const p = await ctx.newPage();
	p.on("pageerror", e => say(false, `${width} ${theme}: ${e.message}`));
	for (const view of views) {
		await p.goto(`${at}?view=${view}&theme=${theme}&motion=0&features=desktop,browser,office`);
		await p.waitForFunction(() => "ready" in globalThis);
		if (view !== "machine") await p.waitForSelector(".rr-loaded", { timeout: 5000 });
		await p.evaluate(async () => {
			await document.fonts.ready;
			await new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r())));
		});
		const faults = await p.evaluate(() => {
			const errors: string[] = [];
			const root = document.documentElement;
			if (root.scrollWidth > innerWidth) errors.push(`overflow ${root.scrollWidth - innerWidth}px`);
			const header = document.querySelector(".brand")!.getBoundingClientRect();
			// No text lies on another one at the top of the page, and the mark keeps its size.
			const top = [...document.querySelectorAll("#testing, .brand, .setup-rail li, .setup-count, section h1")].filter(e => e.getClientRects().length)
				.map(e => ({ name: e.id || e.getAttribute("class") || e.tagName, r: e.getBoundingClientRect() }));
			for (const [i, a] of top.entries()) for (const b of top.slice(i + 1))
				if (Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left) > 1 && Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top) > 1) errors.push(`${a.name} lies on ${b.name}`);
			if (header.width && Math.abs(header.width / header.height - 99 / 24) > .1) errors.push(`the mark has ${header.width} x ${header.height}`);
			const title = [...document.querySelectorAll("section h1")].find(h => h.getClientRects().length)?.getBoundingClientRect();
			const frame = document.querySelector(".rr-desk")?.getBoundingClientRect();
			if (frame && title) {
				if (frame.left < -1 || frame.right > innerWidth + 1 || frame.bottom > innerHeight + 1)
					errors.push(`screen outside viewport (${frame.left},${frame.top},${frame.right},${frame.bottom})`);
				if (Math.abs(header.left - title.left) > 2) errors.push("title and header have different left edges");
				if (matchMedia("(min-width: 60rem)").matches) {
					if (Math.abs(frame.top - title.top) > 2 || title.right > frame.left + 1) errors.push("preview and title alignment");
				} else {
					if (frame.top < title.bottom - 1) errors.push("title must come before preview");
					const next = [...document.querySelectorAll<HTMLElement>(".setup-page > *, .card > *, #home > *")]
						.find(e => e.offsetHeight && e.getBoundingClientRect().top >= title.bottom && !e.matches("h1"));
					if (next && next.getBoundingClientRect().top < frame.bottom - 1) errors.push("text overlaps preview");
				}
				for (const bed of document.querySelectorAll(".rr-bed")) {
					const r = bed.getBoundingClientRect();
					if (r.top < frame.top - 1 || r.bottom > frame.bottom + 1 || r.left < frame.left - 1 || r.right > frame.right + 1)
						errors.push(`cropped ${bed.getAttribute("data-id")}`);
				}
			}
			for (const b of document.querySelectorAll<HTMLElement>("button.main")) if (b.offsetWidth && b.offsetHeight < 43)
				errors.push(`short button ${b.textContent}`);
			return errors;
		});
		if (faults.length) say(false, `${width}@${scale} ${theme} ${view}: ${faults.join(", ")}`);
		if (shots) {
			mkdirSync(shots, { recursive: true });
			await p.screenshot({ path: join(shots, `${view.split("&")[0]}-${width}-${theme}.png`) });
		}
	}
	await ctx.close();
}
console.log(`${views.length} views at ${sizes.length} widths in both themes`);
await browser.close();
server.close();
rmSync(dir, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
