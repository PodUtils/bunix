// SPDX-License-Identifier: 0BSD
// New versions of the site in a real Chromium: a page that is open never gets
// the files of another build, and a file that is missing never makes a page
// wait for ever.   node app/test/updates.ts [CASE...]
//   `tabs` also needs the variables of build.sh

import { rmSync } from "node:fs";
import { otherKernel, readSite, Switch } from "./builds.ts";
import { main } from "./case.ts";
import { PROMPT, sleep, Tab } from "./site.ts";

async function wait(fn: () => Promise<unknown>, what: string, ms = 60_000): Promise<void> {
	for (const end = Date.now() + ms; !(await fn());) {
		if (Date.now() > end) throw new Error(`waited ${ms} ms for: ${what}`);
		await sleep(100);
	}
}
const build = (t: Tab): Promise<string> => t.p.evaluate("globalThis.bunix?.site?.build ?? ''").then(String, () => "");
/** The build that the script of the page is from. */
const script = (t: Tab): Promise<string> => t.p.evaluate("/\\/p\\/(\\w+)\\//.exec(document.querySelector('script[src]').src)[1]");
const worker = (t: Tab, which: "waiting" | "active"): Promise<boolean> => t.p.evaluate(`navigator.serviceWorker.getRegistration().then((r) => !!r?.${which})`);

await main({
	/**
	 * Three tabs over a deployment: one shows the first page of the old build,
	 * one has a machine that runs, and a new one comes. The host does not have
	 * the scripts of the old build any more.
	 */
	tabs: { async run(x) {
		const now = process.env.OUT!, next = otherKernel(`${x.dir}-next`), show = new Switch(x, now), old = readSite(now).site.build, young = readSite(next).site.build;
		await show.to(now);
		const start1 = await x.tab(), start2 = await x.tab(), runs = await x.tab();
		for (const t of [start1, start2, runs]) await t.waitView("setup");
		await wait(() => worker(runs, "active"), "the first service worker");
		await runs.p.evaluate("void bunix.first()");
		await runs.waitRunning();
		await runs.waitText(PROMPT);
		await runs.must("echo mine >/home/user/m; sync");

		await show.to(next);
		let t = await x.tab();
		// The machine of the other tab is the one of this browser.
		await t.waitView("other");
		x.eq(await build(t), old, "while a machine runs, a new tab has the build of the others");
		await wait(() => worker(t, "waiting"), "the new version waits");
		x.eq([await build(runs), await runs.must("cat /home/user/m")], [old, "mine"], "the machine that runs");
		await t.p.close();

		// The old first page starts a machine with its own scripts, while the new version waits.
		await start1.p.evaluate("void bunix.first()");
		await start1.waitRunning();
		await start1.waitText(PROMPT);
		x.eq([await script(start1), await build(start1)], [old, old], "the old first page");
		await start1.must("true");
		await start1.p.close();
		await runs.p.close();

		// Nobody has a machine now: the new version takes over, and the other old first page still works.
		await wait(async () => !(await start2.p.evaluate("navigator.locks.query().then((q) => [...q.held, ...q.pending].filter((l) => l.name.startsWith('bunix-machine-')).length)")), "the locks of the machines");
		t = await x.tab();
		await wait(async () => await build(t) === young, "the new build");
		// This browser has two machines, so the user chooses one.
		await t.waitView("home");
		await t.p.click("#home .machines button");
		await t.waitRunning();
		await t.waitText(PROMPT);
		x.eq(await t.must("uname -s"), "Linux", "a machine with the new page");
		x.eq([await script(start2), await build(start2)], [old, old], "the old first page was not loaded again");
		await start2.p.evaluate("void bunix.first()");
		await start2.waitRunning();
		await start2.waitText(PROMPT);
		await start2.must("true");
		x.eq(await t.p.evaluate("bunix.machines.list().then((l) => l.length)"), 3, "machines");
		show.end();
		rmSync(next, { recursive: true });
	} },

	/** Two open setups of two builds: the clean-up of the newer one leaves the parts of the older one, until that one is closed. */
	wizards: { async run(x) {
		const now = process.env.OUT!, next = otherKernel(`${x.dir}-next`), show = new Switch(x, now), kernel = readSite(now).system.kernel;
		await show.to(now);
		const a = await x.tab(), has = (t: Tab) => t.p.evaluate(`caches.open("bunix-parts").then((c) => c.keys()).then((k) => k.some((r) => r.url.includes("${kernel}")))`);
		await a.waitView("setup");
		await a.p.evaluate(`bunix.content.keep({ digest: "${kernel}", ...bunix.newest.parts["${kernel}"] })`);
		x.eq(await has(a), true, "the kernel of the first setup is kept");
		await show.to(next);
		for (let i = 0; i < 3; i++) {
			const b = await x.tab();
			await b.waitView("setup");
			await b.p.evaluate("bunix.clean()");
			x.eq(await has(a), true, "a setup of the newer build leaves it");
			const young = await build(b) === readSite(next).site.build;
			if (!young) await wait(() => worker(b, "waiting"), "the new version waits");
			await b.p.close();
			if (young) break;
			x.ok(i < 2, "the newer build comes");
		}
		await a.p.close();
		// The browser needs a moment to end the page and what it holds.
		await sleep(1000);
		const c = await x.tab();
		await c.waitView("setup");
		x.eq(await build(c), readSite(next).site.build, "the newer build");
		x.eq(await has(c), false, "without the first setup nobody needs it");
		show.end();
		rmSync(next, { recursive: true });
	} },

	/** The deployment comes between the page and site.json: the page loads again, one time, and says it when that does not help. */
	between: { async run(x) {
		const { site } = readSite(x.s.dir), other = JSON.stringify({ ...site, build: "0123456789ab" });
		let wrong = 1;
		x.s.options.first = (_, res, path) => path === "/site.json" && wrong-- > 0 && !!res.writeHead(200, { "content-type": "application/json", "cache-control": "no-cache" }).end(other);
		let t = await x.tab();
		await wait(async () => await t.view().catch(() => "") === "setup", "the first page after one more load");
		x.eq(await build(t), site.build, "the build after one wrong answer");
		await x.b.close();
		rmSync(x.dir, { recursive: true });
		await x.browser();
		wrong = 1000;
		t = await x.tab();
		await wait(async () => await t.view().catch(() => "") === "problem", "the page says what is wrong", 20_000);
		x.match(await t.p.textContent("#problem"), /Reload the page/);
		await x.b.close();
		rmSync(x.dir, { recursive: true });
		await x.browser();
		x.s.options.first = undefined;
		x.s.refuse = (path) => path === "/site.json";
		t = await x.tab();
		await wait(async () => await t.view().catch(() => "") === "problem", "the page without site.json", 40_000);
		x.eq(await t.p.evaluate("document.getElementById('problem-open').hidden"), true, "no button that needs the site");
	} },

	/** A file of the site is missing at the first visit, on hosts with and without the headers. */
	missing: { options: { isolation: false }, async run(x) {
		const { site } = readSite(x.s.dir);
		x.s.refuse = (path) => path === `/p/${site.build}/files-worker.js`;
		const t0 = Date.now();
		let t = await x.tab();
		await wait(async () => ["problem", "setup"].includes(await t.view()), "the page goes on without its service worker", 12_000);
		x.note(`the page says what is wrong after ${Date.now() - t0} ms: ${(await t.p.textContent("#problem-list"))?.slice(0, 80)}`);
		x.eq(await worker(t, "active"), false, "a service worker without all files");

		// A host that gives a page of text for each file that it does not have.
		x.s.refuse = () => false;
		x.s.options.first = (_, res, path) => path === `/p/${site.build}/files-worker.js` && !!res.writeHead(200, { "content-type": "text/html" }).end("<!doctype html>");
		await t.p.close();
		t = await x.tab();
		await wait(async () => ["problem", "setup"].includes(await t.view()), "the page with a wrong file", 12_000);
		x.eq(await worker(t, "active"), false, "a service worker with a page of text as a script");

		// A new browser: the old one has the script in its HTTP cache.
		await x.b.close();
		rmSync(x.dir, { recursive: true });
		await x.browser();
		x.s.options.first = () => false;
		x.s.refuse = (path) => path === `/p/${site.build}/app.js`;
		x.s.asked.length = 0;
		t = await x.tab();
		await sleep(9000);
		const seen = () => t.p.evaluate("getComputedStyle(document.getElementById('wait')).visibility + ' ' + document.getElementById('wait').offsetHeight") as Promise<string>;
		x.match(await seen(), /^hidden/);
		await wait(async () => /^visible [1-9]/.test(await seen()), "a text when the script of the page is missing", 10_000);
		const tries = () => x.s.asked.filter((p) => p === `/p/${site.build}/app.js`).length;
		x.eq(tries(), 3, "the page loads again twice by itself, and then it waits for the user");

		// The script and the style sheet are missing for a moment only. A new browser again: else its cache has the style sheet.
		await x.b.close();
		rmSync(x.dir, { recursive: true });
		await x.browser();
		const once = new Set([`/p/${site.build}/app.js`, `/p/${site.build}/app.css`]);
		x.s.refuse = (path) => once.delete(path);
		x.s.asked.length = 0;
		t = await x.tab();
		await t.waitView("setup");
		// The service worker asks for the script too.
		x.ok(once.size === 0 && tries() >= 2, `the page is there without any help of the user: ${once.size}, ${tries()}`);
		x.eq(await t.p.evaluate("getComputedStyle(document.body).fontFamily.includes('Atkinson')"), true, "with its look");
		x.eq(await t.p.evaluate("crossOriginIsolated"), true, "with all files, the service worker adds the headers");
	} },

	/** config.json changes without a new build. The kept one is for a visit without internet. */
	config: { async run(x) {
		let text = "{}";
		x.s.options.first = (_, res, path) => path === "/config.json" && !!res.writeHead(200, { "content-type": "application/json", "cache-control": "no-cache" }).end(text);
		let t = await x.tab();
		await t.waitView("setup");
		await wait(() => worker(t, "active"), "the service worker");
		text = '{"relay":"wss://relay.example/"}';
		await t.p.reload();
		await t.waitView("setup");
		x.eq(await t.p.evaluate("bunix.relay"), ["wss://relay.example/"], "the new relay");
		x.s.down = true;
		await t.p.reload();
		await wait(async () => ["problem", "setup"].includes(await t.view()), "the page without a site");
		x.eq(await t.p.evaluate("bunix.relay"), ["wss://relay.example/"], "the relay without internet");
	} },

	/** The page runs no script that is not a file of the site. The other tests turn this rule off, because their tool needs eval(). */
	policy: { async run(x) {
		await x.b.close();
		await x.browser({ csp: true });
		const p = x.b.ctx.pages()[0]!, tab = new Tab(p, x.s);
		await p.goto(x.s.url);
		await tab.waitFor('document.body?.dataset.view === "setup"', 60_000);
		x.eq(await p.evaluate("Array.isArray(globalThis.bunixKeys?.list)"), true, "the script inside the page runs under the rule");
		await p.evaluate("void bunix.first()");
		await tab.waitFor('document.body?.dataset.view === "machine"', 120_000);
		x.eq(await p.evaluate(`(async () => {
			const s = document.createElement("script"), d = document.createElement("div"), m = document.createElement("script");
			s.textContent = "globalThis.pwned = 1";
			m.src = "data:text/javascript,globalThis.pwned=3";
			d.innerHTML = "<img src=x onerror='globalThis.pwned=2'>";
			document.body.append(s, d, m);
			await new Promise((r) => setTimeout(r, 1000));
			return globalThis.pwned ?? null;
		})()`), null, "a script that is no file of the site");
	} },
});
