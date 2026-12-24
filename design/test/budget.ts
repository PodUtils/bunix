// SPDX-License-Identifier: 0BSD
// The limits of the look, in a real browser. Each number here is a promise
// to a weak PC. The scene beside the text will have its own limits again:
// 20 KB with all that belongs to it, no pictures at rest, and nothing that
// stays when Linux has the window.
//
//   CHROME=... node design/test/budget.ts [--shots DIR]
//
//   --shots DIR   also a picture of each page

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
// Nothing is wider than the window, and each button can be hit.
for (const [w, h] of [[360, 740], [1366, 768], [2560, 1440]] as const) for (const view of ["welcome", "system", "use", "features", "pc", "summary", "progress&p=0.4", "ready", "home&life=asleep", "problem&life=failed", "machine"]) {
	const q = `motion=0&view=${view}`, p = await open(q, { width: w, height: h });
	const bad = await p.evaluate(() => ({ wide: document.documentElement.scrollWidth - innerWidth, small: [...document.querySelectorAll<HTMLElement>("button.main")].filter((b) => b.offsetWidth && b.offsetHeight < 43).map((b) => b.textContent) }));
	if (bad.wide > 0 || bad.small.length) say(false, `${view} at ${w}: ${JSON.stringify(bad)}`);
	if (shots) { mkdirSync(shots, { recursive: true }); await p.screenshot({ path: join(shots, `${view.replace(/\W+/g, "-")}-${w}.jpg`), type: "jpeg", quality: 85 }); }
	await p.close();
}
say(true, "11 pages at 360, 1366 and 2560 pixels");
await browser.close();
server.close();
rmSync(dir, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
