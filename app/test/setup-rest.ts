// SPDX-License-Identifier: 0BSD
// The browser cases of a line that is slow, or away, or has a hole, and of the
// files that come while Linux works already. setup.ts runs them.

import type { Case } from "./case.ts";
import { leave, open, page, reach, ready, step, until, works } from "./setup-steps.ts";
import { sleep, Tab } from "./site.ts";

/** A line on which the first download takes some seconds, so that a test can come into the middle of it: 80 Mbit/s. */
export const LINE = { rate: 10e6 };
const SLOW = { rate: 20e6 / 8, rtt: 40, brotli: true };

export const rest: Record<string, Case> = {
	late: { options: LINE, async run(x) {
		const t = await open(x);
		await t.p.click("#setup-own");
		await until(t, "the page of the programs", "document.getElementById('setup').dataset.page === 'features'", 20_000);
		await t.p.click("#feature-tools");
		for (const p of ["features", "pc", "summary"]) {
			x.eq(await page(t), p, "the page");
			await t.p.click("#setup button.main");
		}
		for (const state of ["starting", "features"]) {
			await reach(x, t, state, "true");
			x.s.down = true;
			await x.b.ctx.setOffline(true);
			await sleep(20_000);
			x.note(`20 s without a line in ${state}: at ${await step(t)}, "${await t.p.evaluate("document.querySelector('.trouble:not([hidden])')?.innerText ?? ''")}"`);
			x.s.down = false;
			await x.b.ctx.setOffline(false);
		}
		await ready(x, t);
		await works(x, t, ["tools"]);
	} },
	early: { options: SLOW, async run(x) {
		const t = await open(x), t0 = Date.now();
		await t.p.click("#setup button.main");
		await ready(x, t);
		x.match(await t.p.textContent("#setup-rest"), /still downloads \d+ MB/);
		await t.p.click("#setup button.main");
		await t.waitRunning();
		await t.must("echo early >/home/user/file; sync");
		x.note(`20 Mbit/s, 40 ms: ${((Date.now() - t0) / 1000).toFixed(1)} s and ${(x.s.bytes / 1e6).toFixed(0)} MB from the click to the first command`);
		await until(t, "all files", "document.body.dataset.offline === 'ready'", 5 * 60_000);
		x.note(`all files are here after ${((Date.now() - t0) / 1000).toFixed(0)} s`);
		await leave(x, t);
		await x.browser();
		x.s.down = true;
		await x.b.ctx.setOffline(true);
		const again = await open(x);
		await again.waitRunning();
		x.eq(await again.must("cat /home/user/file"), "early", "the file of the user, without internet");
	} },
	hole: { options: SLOW, async run(x) {
		// The site has lost two pieces of the image. The settings need the first one, and nothing before the end needs the other one.
		const { image } = x.s.main, { files } = x.s.release.parts[image]!, piece = (at: number) => `/c/${image}/${files[Math.floor(files.length * at)]}`;
		let lost = [piece(.6), piece(.85)], asked = 0;
		x.s.refuse = (path) => lost.includes(path) && (path !== piece(.85) || ++asked > 0);
		const t = await open(x);
		await t.p.click("#setup button.main");
		await until(t, "the words about the site", "/The site isn't responding/.test(document.querySelector('.trouble:not([hidden])')?.innerText)", 120_000);
		await sleep(10_000);
		lost = lost.slice(1);
		await ready(x, t);
		x.match(await t.p.textContent("#setup-rest"), /still downloads \d+ MB/);
		await t.p.click("#setup button.main");
		await t.waitRunning();
		await t.must("echo hole >/home/user/file; sync");
		for (const end = Date.now() + 150_000; !asked && Date.now() < end;) await sleep(100);
		x.ok(asked, "the page asked for the lost piece");
		x.b.kill("browser");
		await x.b.gone();
		await x.browser();
		const next = await open(x, "kill");
		await next.waitRunning();
		x.eq(await next.must("cat /home/user/file"), "hole", "the file after a kill with a hole in the image");
		x.ok(await next.p.evaluate("document.body.dataset.offline !== 'ready'"), "the page does not promise a start without internet");
		x.s.refuse = () => false;
		await next.waitFor("document.body.dataset.offline === 'ready'", 300_000);
	} },
	room: { options: SLOW, async run(x) {
		// The drive gets full while the rest comes. It is the drive and not the site, and the page says so.
		const t = await open(x), cdp = await x.b.ctx.newCDPSession(t.p), quota = (quotaSize?: number) => cdp.send("Storage.overrideQuotaForOrigin", { origin: new URL(x.s.url).origin, ...(quotaSize ? { quotaSize } : {}) });
		const said = "(document.getElementById('s-rest').checkVisibility() ? document.getElementById('s-rest').innerText : '')";
		await t.p.click("#setup button.main");
		await ready(x, t);
		await t.p.click("#setup button.main");
		await t.waitRunning();
		await t.must("echo room >/home/user/file; sync");
		await quota(1e6);
		await t.waitFor(`/no room on the drive/.test(${said})`, 120_000);
		x.note(await t.p.evaluate(said) as string);
		await quota();
		await t.waitFor("document.body.dataset.offline === 'ready'", 300_000);
		x.eq(await t.must("cat /home/user/file"), "room", "the file of the user");
	} },
	pair: { options: SLOW, async run(x) {
		// A second Linux with the same image, set up while the first one still loads the rest.
		const a = await open(x);
		await a.p.click("#setup button.main");
		await ready(x, a);
		await a.p.click("#setup button.main");
		await a.waitRunning();
		await a.must("echo first >/home/user/file; sync");
		const p = await x.b.ctx.newPage(), b = new Tab(p, x.s);
		await p.goto(`${x.s.url}?new`);
		await b.waitFor("document.getElementById('setup')?.dataset.page === 'welcome'", 30_000);
		await p.click("#setup button.main");
		await ready(x, b);
		x.ok(await a.p.evaluate("document.body.dataset.offline !== 'ready'"), "the first one still loads");
		await p.click("#setup button.main");
		await b.waitRunning();
		x.eq(await b.must("test ! -e /home/user/file && echo new"), "new", "the second one has its own home");
		// The tab that loads goes away. The other one goes on with the load.
		await a.p.close();
		await b.waitFor("document.body.dataset.offline === 'ready'", 300_000);
	} },
};
