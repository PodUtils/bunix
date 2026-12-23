// SPDX-License-Identifier: 0BSD
// The limits of the look, in a real browser that draws without a graphics
// card. Each number here is a promise to a weak PC.
//
//   CHROME=... node design/test/budget.ts [--shots DIR] [--times]
//
//   --shots DIR   also a picture of each page
//   --times       only the time of the pictures; it needs a quiet machine

import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { brotliCompressSync } from "node:zlib";
import { chromium, type Page } from "playwright-core";

/** Bytes after compression. */
const SCENE = 20_000, STYLE = 7_000, FONTS = 60_000;
/** The way of a layout that moves while the page loads (CLS). */
const SHIFT = .02;
/** Bytes of memory that may stay when Linux has the window, against a page that never had the cloth. */
const LEFT = 2e6;

const root = join(import.meta.dirname, "../.."), args = process.argv.slice(2), shots = args.includes("--shots") ? args[args.indexOf("--shots") + 1]! : null;
let failed = 0;
const say = (ok: boolean, what: string) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed++; };

const dir = mkdtempSync(join(tmpdir(), "bunix-design-")), esbuild = join(root, "node_modules/.bin/esbuild"), run = (cmd: string, a: string[]) => execFileSync(cmd, a, { cwd: root, stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, ESBUILD: esbuild } });
run("sh", ["design/demo/build.sh", dir]);
const packed = (f: string | Buffer) => brotliCompressSync(typeof f === "string" ? readFileSync(join(dir, f)) : f).length;
const scene = packed(run(esbuild, ["design/src/stage.ts", "--bundle", "--format=esm", "--target=chrome137", "--minify"]));
say(scene <= SCENE, `the scene with all that belongs to it: ${scene} bytes compressed (at most ${SCENE})`);
say(packed("bunix.css") <= STYLE, `the style sheet: ${packed("bunix.css")} bytes compressed (at most ${STYLE})`);
const fonts = readdirSync(dir).filter((f) => f.endsWith(".woff2")).reduce((n, f) => n + readFileSync(join(dir, f)).length, 0);
say(fonts <= FONTS, `the fonts: ${fonts} bytes (at most ${FONTS})`);

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const server = createServer((q, r) => {
	const p = new URL(q.url!, "http://x").pathname, f = p === "/" ? "index.html" : p.slice(1);
	try {
		const b = readFileSync(join(dir, f.replaceAll("..", "")));
		r.writeHead(200, { "content-type": TYPES[extname(f)] ?? "application/octet-stream", "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" }).end(b);
	} catch { r.writeHead(404).end(); }
}).listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const at = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
const browser = await chromium.launch({ executablePath: process.env.CHROME!, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--enable-precise-memory-info", "--js-flags=--expose-gc"] });
interface Stage { frames: number; running: boolean; facts: { now: { life: string } } }
declare const stage: Stage;
const frames = (p: Page) => p.evaluate(() => stage.frames);
async function open(query: string, size = { width: 1366, height: 768 }): Promise<Page> {
	const p = await browser.newPage({ viewport: size });
	p.on("pageerror", (e) => say(false, `${query}: ${e}`));
	p.on("console", (m) => { if (m.type() === "error") say(false, `${query}: ${m.text()}`); });
	await p.addInitScript(() => { const w = globalThis as unknown as { shift: number }; w.shift = 0; new PerformanceObserver((l) => { for (const e of l.getEntries() as unknown as { value: number }[]) w.shift += e.value; }).observe({ type: "layout-shift", buffered: true }); });
	await p.goto(`${at}?software&${query}`);
	await p.waitForFunction(() => typeof stage !== "undefined" && document.querySelector("#cloth[data-drawn]"), null, { timeout: 30_000 });
	return p;
}

if (!args.includes("--times")) {
	// Still: no picture is drawn while nothing changes.
	for (const q of ["view=welcome", "view=system&system=arch", "view=progress&p=0.4", "view=home&life=asleep", "view=home&life=awake", "view=problem&life=failed"]) {
		const p = await open(q);
		await p.waitForTimeout(2500);
		const a = await frames(p);
		await p.waitForTimeout(1500);
		const n = await frames(p) - a, shift = await p.evaluate(() => (globalThis as unknown as { shift: number }).shift);
		say(n === 0, `${q}: ${n} pictures in 1.5 s at rest`);
		say(shift <= SHIFT, `${q}: the layout moves by ${shift.toFixed(3)} (at most ${SHIFT})`);
		await p.close();
	}
	// Linux takes the window: nothing of the cloth stays.
	{
		const plain = await browser.newPage(), memory = (x: Page) => x.evaluate(() => { (globalThis as unknown as { gc(): void }).gc(); return (performance as unknown as { memory: { usedJSHeapSize: number } }).memory.usedJSHeapSize; });
		await plain.goto(`${at}?view=machine`);
		await plain.waitForTimeout(500);
		const without = await memory(plain);
		await plain.close();
		const p = await open("view=ready");
		await p.evaluate(() => { const c = document.getElementById("cloth") as HTMLCanvasElement; Object.assign(globalThis, { old: c.getContext("webgl2") }); });
		await p.click("#setup-next");
		await p.waitForFunction(() => document.body.dataset.view === "machine" && !stage.running, null, { timeout: 30_000 });
		const lost = await p.evaluate(() => { const g = globalThis as unknown as { old: WebGL2RenderingContext | null }, l = !!g.old?.isContextLost(); g.old = null; return l; }), size = await p.evaluate(() => { const c = document.getElementById("cloth") as HTMLCanvasElement; return c.width * c.height; });
		say(lost && size <= 1, "when Linux has the window, the WebGL context is given back and the canvas is empty");
		const bytes = await memory(p) - without;
		say(bytes <= LEFT, `and ${(bytes / 1e6).toFixed(2)} MB of its memory stay (at most ${LEFT / 1e6})`);
		await p.click("#m-off");
		await p.waitForFunction(() => stage.running && !document.body.dataset.cover, null, { timeout: 30_000 });
		say(true, "the cloth comes back when Linux goes to sleep");
		await p.close();
	}
	// Nothing is wider than the window, and each button can be hit.
	for (const [w, h] of [[360, 740], [1366, 768], [2560, 1440]] as const) for (const view of ["welcome", "system", "use", "features", "pc", "summary", "progress&p=0.4", "ready", "home&life=asleep", "problem&life=failed", "machine"]) {
		const q = `motion=0&view=${view}`, p = view === "machine" ? await browser.newPage({ viewport: { width: w, height: h } }) : await open(q, { width: w, height: h });
		if (view === "machine") await p.goto(`${at}?${q}`);
		const bad = await p.evaluate(() => ({ wide: document.documentElement.scrollWidth - innerWidth, small: [...document.querySelectorAll<HTMLElement>("button.main")].filter((b) => b.offsetWidth && b.offsetHeight < 43).map((b) => b.textContent) }));
		if (bad.wide > 0 || bad.small.length) say(false, `${view} at ${w}: ${JSON.stringify(bad)}`);
		if (shots) { mkdirSync(shots, { recursive: true }); await p.screenshot({ path: join(shots, `${view.replace(/\W+/g, "-")}-${w}.jpg`), type: "jpeg", quality: 85 }); }
		await p.close();
	}
	say(true, "11 pages at 360, 1366 and 2560 pixels");
} else {
	// How long the CPU works for the still picture, and how fast the moving one is when the CPU has to draw it.
	const p = await open("flat&view=progress&p=0.4");
	const still = await p.evaluate(() => { const t: number[] = []; for (let i = 0; i < 12; i++) { const a = performance.now(); (stage as unknown as { theme(): void }).theme(); t.push(performance.now() - a); } return t.sort((x, y) => x - y)[6]!; });
	console.log(`a still picture: ${still.toFixed(0)} ms of the CPU`);
	await p.close();
	const s = await open("view=home&life=asleep");
	await s.waitForTimeout(1500);
	const t = await s.evaluate(async () => { const a = stage.frames, from = performance.now(); document.getElementById("home-wake")!.click(); let n = 0; await new Promise((r) => { const wait = () => { n = Math.max(n, stage.frames - a); if (document.body.dataset.view === "machine") r(null); else setTimeout(wait, 10); }; wait(); }); return { ms: performance.now() - from, n }; });
	console.log(`into Linux with software drawing: ${Math.round(t.ms)} ms, ${t.n} pictures`);
	await s.close();
}
await browser.close();
server.close();
rmSync(dir, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
