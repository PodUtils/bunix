// SPDX-License-Identifier: 0BSD
// Firefox in the desktop with pages of the internet, as a person uses it: a
// click on its button in the panel, an address typed, a page read. Gives the
// times of the page's clock, the memory, and a picture of each step.
//
//   node desktop/test/firefox.ts [ROUNDS]
//
// Environment: see desk.ts. IMAGE has the features desktop and firefox. The
// guest needs the internet: QUERY has relay=... or relays=FILE. TAG names the
// row in JSON_OUT (one line for each round). SHOT: a directory for pictures.
// STOCK=1: without the settings of feature/firefox.

import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { Desk, sleep } from "./desk.ts";

const rounds = Number(process.argv[2] ?? 1), mem = Number(process.env.MEM ?? 1024), SCRIPT = "/usr/lib/podos/web-desktop";
/** Address, a word of its title, and what a person reads there. */
const PAGES = [
	["example", "https://example.com/", /Example Domain/],
	["news", "https://en.wikipedia.org/wiki/Portal:Current_events", /Current events/],
] as const;
const s1 = (ms: number) => Math.round(ms / 100) / 10;

async function round(i: number): Promise<Record<string, unknown>> {
	const d = new Desk({ name: `firefox-${process.env.TAG ?? "x"}`, memMiB: mem, cpus: Number(process.env.CPUS ?? 1), query: process.env.QUERY, size: { width: 1366, height: 650 } });
	const r: Record<string, unknown> = { tag: process.env.TAG ?? "", mem, round: i };
	const now = () => d.eval<number>("performance.now()"), shot = (k: string) => process.env.SHOT ? d.shot(`${process.env.SHOT}/firefox-${process.env.TAG ?? "x"}-${k}.png`) : null;
	const titles = () => d.sh("DISPLAY=:0 icesh list 2>/dev/null", "user");
	/** Colours in the area of the web page: an empty page has one or two. */
	const colours = () => d.eval<number>("(() => { const s = lab.view.screen, set = new Set(); for (let y = 170; y < s.height - 60; y += 3) for (const c of lab.pixels({ x: 30, y, width: s.width - 60, height: 1 })) set.add(c); return set.size; })()");
	const quiet = async (from: number) => {
		try {
			return s1(await d.eval<number>("lab.calm(1500, 0.35, 180000)") - from);
		} catch {
			return "never";
		}
	};
	const memory = async (k: string) => {
		r[`${k}GuestMiB`] = Math.round(await d.guestUsed());
		const m = d.memory();
		r[`${k}TabMiB`] = Math.round(m.tab);
		r[`${k}BrowserMiB`] = Math.round(m.all);
	};
	const click = async () => {
		const t = await now();
		await d.page.mouse.click(92, 634);
		await d.until("the window of Firefox", async () => /Mozilla Firefox/.test(await titles()), 600_000, 250);
		return t;
	};
	try {
		await d.start();
		r.boot = s1((await d.boot()).user!);
		await d.sh("systemctl is-system-running --wait");
		await d.overlay();
		// `rm` without -f: a wrong path must not look like a measurement of the usual Firefox.
		if (process.env.STOCK === "1") assert.equal(await d.sh("rm /usr/share/firefox-esr/browser/defaults/preferences/web-desktop.js"), "");
		r.stock = process.env.STOCK === "1";
		let t = await now();
		assert.match(await d.sh(`${SCRIPT} start; echo rc=$?`), /rc=0/);
		await d.eval("lab.calm(800, 0.3)");
		r.desktop = s1(await now() - t - 800);
		await d.eval("(lab.view.box.focus(), 0)");
		await memory("desktop");
		t = await click();
		r.window = s1(await now() - t);
		r.windowQuiet = await quiet(t);
		await memory("blank");
		await shot("blank");
		// The settings of the image are read, and no page of a first run is there.
		for (const [k, url, title] of PAGES) {
			await d.page.keyboard.press("Control+l");
			await sleep(700);
			await d.page.keyboard.type(url, { delay: 80 });
			await d.eval("lab.calm(600, 0.5, 60000)").catch(() => {});
			t = await now();
			await d.page.keyboard.press("Enter");
			await d.until(`the title of ${url}`, async () => title.test(await titles()), 300_000, 200);
			await d.until(`the text of ${url}`, async () => await colours() > 8, 300_000, 200);
			r[k] = s1(await now() - t);
			r[`${k}Quiet`] = await quiet(t);
			await memory(k);
			await shot(k);
		}
		// Reading: turns of the wheel, and pictures each second.
		await d.page.mouse.move(600, 350);
		const drawn = await d.record(async () => {
			for (let n = 0; n < 20; n++) {
				await d.page.mouse.wheel(0, 120);
				await sleep(50);
			}
			await d.eval("lab.calm(700, 0.4, 60000)").catch(() => {});
		});
		r.wheelFrames = drawn.length;
		r.wheelS = drawn.length > 1 ? s1(drawn.at(-1)!.at - drawn[0]!.at) : null;
		await shot("scrolled");
		await d.page.keyboard.press("Alt+F4");
		await d.until("the end of Firefox", async () => !/Mozilla Firefox/.test(await titles()), 60_000);
		await d.until("its processes end", async () => /^0/.test(await d.sh("pgrep -c firefox-esr")), 60_000, 300);
		t = await click();
		r.warmWindow = s1(await now() - t);
	} catch (e) {
		r.error = String((e as Error).message).slice(0, 400);
		await shot("error")?.catch(() => {});
		console.log(await d.sh("journalctl -b --no-pager -p warning | tail -6; free -m; dmesg | tail -3").catch(String));
		process.exitCode = 1;
	}
	await d.close();
	return r;
}

for (let i = 1; i <= rounds; i++) {
	const r = await round(i);
	console.log(JSON.stringify(r));
	if (process.env.JSON_OUT) appendFileSync(process.env.JSON_OUT, `${JSON.stringify(r)}\n`);
}
