// SPDX-License-Identifier: 0BSD
// New versions of the site in a real Chromium: a page that is open never gets
// the files of another build, and a file that is missing never makes a page
// wait for ever.   node app/test/updates.ts [CASE...]
//   `tabs` also needs the variables of build.sh

import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { otherKernel, readSite, Switch } from "./builds.ts";
import { main } from "./case.ts";
import { sleep, type Tab } from "./site.ts";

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
		x.eq([await script(start1), await build(start1)], [old, old], "the old first page");
		await start1.must("true");
		await start1.p.close();
		await runs.p.close();

		// Nobody has a machine now: the new version takes over, and the other old first page still works.
		await wait(async () => !(await start2.p.evaluate("navigator.locks.query().then((q) => q.held.length)")), "the locks");
		t = await x.tab();
		await wait(async () => await build(t) === young, "the new build");
		await t.waitRunning();
		x.eq(await t.must("uname -s"), "Linux", "a machine with the new page");
		x.eq([await script(start2), await build(start2)], [old, old], "the old first page was not loaded again");
		await start2.p.evaluate("void bunix.first()");
		await start2.waitRunning();
		await start2.must("true");
		x.eq(await t.p.evaluate("bunix.machines.list().then((l) => l.length)"), 3, "machines");
		show.end();
		rmSync(next, { recursive: true });
	} },

	/** A machine of an older version goes to the page that made it. Nothing of it changes, and "erase" is not offered when the site does not have that page. */
	older: { async run(x) {
		const id = "a".repeat(32), release = "1".repeat(64), record = JSON.stringify({ format: 1, id, state: "ready", used: Date.now(), release });
		const put = `(async () => { const b = await navigator.storageBuckets?.open("web-disk"); let d = await (b ?? navigator.storage).getDirectory(); for (const n of ["machines", "${id}"]) d = await d.getDirectoryHandle(n, { create: true });
			const w = await (await d.getFileHandle("machine.json", { create: true })).createWritable(); await w.write(${JSON.stringify(record)}); await w.close(); })()`;
		const left = "(async () => { const b = await navigator.storageBuckets?.open('web-disk'); let d = await (b ?? navigator.storage).getDirectory(); d = await (await d.getDirectoryHandle('machines')).getDirectoryHandle('" + id + "'); return (await (await d.getFileHandle('machine.json')).getFile()).text(); })()";
		let t = await x.tab();
		await t.waitView("setup");
		await t.p.evaluate(put);
		// The site does not have the old page.
		await t.p.reload();
		await wait(async () => await t.view().catch(() => "") === "problem", "the text");
		x.match(await t.p.textContent("#problem"), /starts only with that version.*Nothing was changed/s);
		x.eq(await t.p.evaluate("document.getElementById('problem-erase').hidden"), true, "no offer to erase it");
		x.eq(await t.p.evaluate(left), record, "the machine");

		const was = JSON.parse(readFileSync(`${x.s.dir}/releases.json`, "utf8")) as object, build = "0123456789ab";
		x.s.options.first = (_, res, path) => {
			if (path === "/releases.json") return !!res.writeHead(200, { "content-type": "application/json", "cache-control": "no-cache" }).end(JSON.stringify({ ...was, versions: [{ protocol: 1, build, release, run: 1 }] }));
			return path === `/v/${build}/` && !!res.writeHead(200, { "content-type": "text/html", "cross-origin-embedder-policy": "require-corp", "cross-origin-opener-policy": "same-origin" }).end("<!doctype html><title>the old page</title>");
		};
		await t.p.reload();
		await wait(async () => await t.p.evaluate("location.href").catch(() => "") === `${x.s.url}v/${build}/?m=${id}`, "the old page");
		x.eq(await t.p.evaluate("document.title"), "the old page", "the old page");
		x.eq(await t.p.evaluate("navigator.locks.query().then((q) => q.held.filter((l) => l.name.startsWith('bunix-machine-')).length)"), 0, "locks on machines");
		await t.p.close();
		t = await x.tab();
		await wait(async () => (await t.p.evaluate("location.pathname").catch(() => "")) === `/v/${build}/`, "the last used machine opens at the usual address too");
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
		t = await x.tab();
		await sleep(9000);
		const seen = () => t.p.evaluate("getComputedStyle(document.getElementById('wait')).visibility + ' ' + document.getElementById('wait').offsetHeight") as Promise<string>;
		x.match(await seen(), /^hidden/);
		await wait(async () => /^visible [1-9]/.test(await seen()), "a text when the script of the page is missing", 10_000);

		x.s.refuse = () => false;
		t = await x.tab();
		await t.waitView("setup");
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
		const p = x.b.ctx.pages()[0]!, view = () => p.evaluate("document.body?.dataset.view") as Promise<string>;
		await p.goto(x.s.url);
		await wait(async () => await view() === "setup", "the first page");
		await p.evaluate("void bunix.first()");
		await wait(async () => await view() === "machine", "a machine", 120_000);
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
