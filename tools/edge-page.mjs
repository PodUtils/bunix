// SPDX-License-Identifier: 0BSD
// A list of steps on a page in the browser, for a test that needs no program
// of its own (edge.yml).
//
//   CHROME=... node tools/edge-page.mjs DIR STEPS.json     (in the checkout under test)
//
// DIR is given with the server of the site (app/serve.ts). STEPS.json is a list,
// or { "rounds": 20, "steps": [...] }. A step is one of these, with an
// optional "name", a limit "ms", "first" (only in the first round) or "later"
// (only after it):
//
//   { "open": "path" }        this tab goes to the page       { "tab": "path" }   the same in a new tab
//   { "wait": "text" }        the text is on the page         { "until": "js" }   the expression is true
//   { "see": "css" }          the element is visible          { "click": "css" }  or [x, y]
//   { "type": "text" }        the keys of this text           { "press": "Enter" }
//   { "eval": "js" }          the result goes into the log    { "reload": true }
//   { "sleep": 1000 }                                         { "shot": "name" }  a picture
//   { "close": true }         the browser ends as it should   { "kill": true }    it dies without a word
//
// After "close" and "kill", "open" starts the browser again with the same
// profile. Exit codes: 0 all steps are good, 1 one is not, 64 usage.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [dir, list] = process.argv.slice(2), exe = process.env.CHROME;
if (!dir || !list || !exe) {
	console.error("usage: CHROME=... edge-page.mjs DIR STEPS.json");
	process.exit(64);
}
const root = resolve("."), given = JSON.parse(readFileSync(list, "utf8")), { steps, rounds = 1 } = Array.isArray(given) ? { steps: given } : given;
const { chromium } = createRequire(join(root, "package.json"))("playwright-core"), { siteServer, listen } = await import(pathToFileURL(join(root, "app/serve.ts")).href);
const server = siteServer(resolve(dir)), base = `http://localhost:${await listen(server)}/`, profile = mkdtempSync(join(process.env.TEST_WORK ?? root, "edge-page-")), pictures = process.env.PICTURES ?? root;
const say = (o) => console.log(JSON.stringify(o).slice(0, 2000)), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ctx = null, page, code = 0;

const watch = (p) => {
	p.on("console", (m) => say({ console: m.type(), text: m.text() }));
	p.on("pageerror", (e) => say({ pageerror: String(e.stack ?? e) }));
	p.on("crash", () => say({ crash: true }));
};
async function browser() {
	if (ctx) return;
	ctx = await chromium.launchPersistentContext(profile, { executablePath: exe, headless: false, viewport: null, args: ["--no-first-run", "--window-size=1366,768"], ignoreDefaultArgs: ["--disable-back-forward-cache", "--disable-renderer-backgrounding"] });
	page = ctx.pages()[0];
	ctx.pages().forEach(watch);
	ctx.on("page", watch);
}
/** Only the processes of our own profile end. */
function kill() {
	const own = `*${profile.split(/[\\/]/).at(-1)}*`;
	if (process.platform === "win32") spawnSync("powershell", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'ms*' -or $_.Name -like 'chrom*' } | Where-Object { $_.CommandLine -like $env:OWN } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"], { env: { ...process.env, OWN: own } });
	else for (const pid of readdirSync("/proc").filter((n) => /^\d+$/.test(n))) try {
		if (Number(pid) !== process.pid && readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(own.slice(1, -1))) process.kill(Number(pid), "SIGKILL");
	} catch { /* it ended before */ }
	ctx = null;
}
/** Not with waitForFunction(): it needs eval(), and the rules of the page forbid that. */
async function until(js, ms = 60_000) {
	for (const end = Date.now() + ms; ; await sleep(50)) {
		// The page can load again in the middle.
		if (await page.evaluate(`!!(${js})`).catch(() => false)) return;
		if (Date.now() > end) throw new Error(`waited ${ms} ms for ${js.slice(0, 200)}`);
	}
}
const go = (path) => page.goto(new URL(path === true ? "." : path || ".", base).href, { waitUntil: "commit" }).then(() => undefined);
const DO = {
	open: async (s) => { await browser(); await go(s.open); },
	tab: async (s) => { await browser(); page = await ctx.newPage(); await go(s.tab); },
	wait: (s) => until(`document.body?.innerText.includes(${JSON.stringify(s.wait)})`, s.ms),
	until: (s) => until(s.until, s.ms),
	see: (s) => page.locator(s.see).first().waitFor({ timeout: s.ms ?? 60_000 }),
	click: (s) => Array.isArray(s.click) ? page.mouse.click(...s.click) : page.locator(s.click).first().click({ timeout: s.ms ?? 30_000 }),
	type: (s) => page.keyboard.type(s.type, { delay: s.delay ?? 20 }),
	press: (s) => page.keyboard.press(s.press),
	eval: (s) => page.evaluate(s.eval),
	reload: async () => void await page.reload({ waitUntil: "commit" }),
	sleep: (s) => sleep(Math.min(300_000, s.sleep)),
	close: async () => { await ctx?.close(); ctx = null; },
	kill: async () => kill(),
	shot: async (s) => void await page.screenshot({ path: join(pictures, `${String(s.shot).replace(/[^\w-]/g, "_")}.png`) }),
};
try {
	for (let round = 1; round <= Math.min(100, rounds); round++) for (const s of steps) {
		if (s.first && round > 1 || s.later && round === 1) continue;
		const step = Object.keys(DO).find((k) => k in s), t0 = performance.now();
		if (!step) throw new Error(`no such step: ${JSON.stringify(s)}`);
		const result = await DO[step](s);
		say({ round, step, name: s.name, ms: Math.round(performance.now() - t0), result });
	}
} catch (e) {
	code = 1;
	say({ failed: String(e.message) });
	if (ctx) await page.screenshot({ path: join(pictures, "failed.png") }).catch(() => {});
}
await ctx?.close().catch(kill);
for (let i = 0; i < 5; i++) try { rmSync(profile, { recursive: true, force: true }); break; } catch { await sleep(1000); }
process.exit(code);
