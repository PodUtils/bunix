// SPDX-License-Identifier: 0BSD
// The first page and each step of setup, as a person sees them: on a laptop
// and on a phone, light and dark. It runs on the packed site, with all that a
// publication adds to the page. No text may lie on other text, nothing may be
// wider than the screen, and the mark keeps its form.
//
//   node test/look.ts pages      the first page and the steps
//   node test/look.ts desktop    a site with a desktop: the picture that setup
//                                shows, and the desktop that a person then gets,
//                                side by side in desktop-light.png and -dark.png
//
// PICTURES names a directory for the pictures. Somebody looks at them before a
// publication, and says so in the file SEEN there (scripts/own-record.mjs).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { main, type Bench } from "./case.ts";
import { open, page, ready, until } from "./setup-steps.ts";
import { sleep, type Tab } from "./site.ts";

const SIZES = [["laptop", 1366, 768], ["phone", 390, 844], ["small-phone", 360, 640]] as const;

/** What is wrong with the page as it is. Runs in the page. */
const FAULTS = `(() => {
	const bad = [], root = document.documentElement, texts = [], seen = { checkOpacity: true, checkVisibilityCSS: true };
	if (root.scrollWidth > innerWidth) bad.push("the page is " + (root.scrollWidth - innerWidth) + " px wider than the screen");
	for (const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); w.nextNode();) {
		const at = w.currentNode, of = at.parentElement;
		if (!at.data.trim() || !of.checkVisibility(seen) || of.closest("[aria-hidden=true], noscript, script, style, svg")) continue;
		const range = document.createRange();
		range.selectNodeContents(at);
		// A text that only a screen reader gets has no size, or stands in a box of 1 px.
		const box = of.getBoundingClientRect();
		if (box.width <= 1 || box.height <= 1) continue;
		for (const r of range.getClientRects()) if (r.width > 1 && r.height > 1) texts.push({ of, r, say: at.data.trim().slice(0, 30) });
	}
	// The page scrolls under a bar that stays: that is no fault.
	const bar = (e, other) => { for (; e && !e.contains(other); e = e.parentElement) if (/fixed|sticky/.test(getComputedStyle(e).position)) return root.scrollHeight > innerHeight; return false; };
	for (const [i, a] of texts.entries()) for (const b of texts.slice(i + 1)) {
		if (a.of === b.of || bar(a.of, b.of) || bar(b.of, a.of)) continue;
		// Lines of one text stand close; a third of the smaller one is no accident.
		const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left), h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
		if (w > 2 && h > Math.min(a.r.height, b.r.height) / 3) bad.push('"' + a.say + '" lies on "' + b.say + '"');
	}
	const mark = document.querySelector(".brand")?.getBoundingClientRect();
	if (!mark?.width) bad.push("the mark is not there");
	else if (Math.abs(mark.width / mark.height - 99 / 24) > 0.1) bad.push("the mark has " + mark.width.toFixed(0) + " x " + mark.height.toFixed(0) + " px");
	return { texts: texts.length, bad: [...new Set(bad)] };
})()`;

async function look(x: Bench): Promise<void> {
	const dir = process.env.PICTURES ?? join(x.dir, "..", "look"), t = await open(x), p = t.p as typeof t.p & { emulateMedia(o: object): Promise<void> };
	mkdirSync(dir, { recursive: true });
	const bad: string[] = [], steps: string[] = [];
	const shot = async (name: string) => {
		steps.push(name);
		for (const [size, width, height] of SIZES) for (const colorScheme of ["light", "dark"]) {
			await p.setViewportSize({ width, height });
			await p.emulateMedia({ colorScheme, reducedMotion: "reduce" });
			await sleep(600);
			const r = await p.evaluate(FAULTS) as { texts: number; bad: string[] };
			x.ok(r.texts > 5, `${name}, ${size}: the page has ${r.texts} texts`);
			for (const b of r.bad) bad.push(`${name}, ${size}, ${colorScheme}: ${b}`);
			await p.screenshot({ path: join(dir, `${steps.length}-${name}-${size}-${colorScheme}.png`) });
		}
	};
	x.ok(await p.evaluate("document.title") !== "", "the page has a title");
	await sleep(2000);
	await shot("welcome");
	await p.setViewportSize({ width: 1366, height: 768 });
	await p.click("#setup-own");
	for (const s of ["system", "use", "features", "pc", "summary"]) {
		if (await page(t) !== s) continue;
		await shot(s);
		if (s !== "summary") await p.click("#setup button.main");
		await sleep(400);
	}
	x.ok(steps.length >= 4 && steps.at(-1) === "summary", `each step had its pictures: ${steps.join(", ")}`);
	x.note(`${steps.length} pages at ${SIZES.length} sizes in two themes; pictures in ${dir}`);
	if (bad.length) throw new Error(`the look of the page:\n  ${bad.join("\n  ")}`);
}

/**
 * How much of the colours two pictures share, 0 to 1, and both side by side.
 * Runs in the page. With other windows open the same desktop still has most of
 * its colours; another desktop does not.
 */
const PAIR = `(async (a, b) => {
	const bytes = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
	const both = await Promise.all([a, b].map((s) => createImageBitmap(new Blob([bytes(s)], { type: "image/png" }))));
	const colours = both.map((im) => {
		const g = new OffscreenCanvas(320, 180).getContext("2d"), n = new Float64Array(512);
		g.drawImage(im, 0, 0, 320, 180);
		const d = g.getImageData(0, 0, 320, 180).data;
		for (let i = 0; i < d.length; i += 4) n[(d[i] >> 5) * 64 + (d[i + 1] >> 5) * 8 + (d[i + 2] >> 5)] += 1 / (320 * 180);
		return n;
	});
	const height = 700, wide = both.map((im) => Math.round(im.width * height / im.height)), c = new OffscreenCanvas(wide[0] + wide[1] + 20, height), g = c.getContext("2d");
	g.fillStyle = "#f0f";
	g.fillRect(0, 0, c.width, height);
	g.drawImage(both[0], 0, 0, wide[0], height);
	g.drawImage(both[1], wide[0] + 20, 0, wide[1], height);
	const out = new Uint8Array(await (await c.convertToBlob({ type: "image/png" })).arrayBuffer());
	let text = "";
	for (let i = 0; i < out.length; i += 8192) text += String.fromCharCode(...out.subarray(i, i + 8192));
	return { same: colours[0].reduce((s, v, i) => s + Math.min(v, colours[1][i]), 0), picture: btoa(text) };
})`;

/** Setup shows a picture of the desktop. The desktop that a person gets has to be that one. */
async function desktop(x: Bench): Promise<void> {
	const dir = process.env.PICTURES ?? join(x.dir, "..", "look"), t = await open(x), p = t.p as typeof t.p & { emulateMedia(o: object): Promise<void> };
	mkdirSync(dir, { recursive: true });
	await p.setViewportSize({ width: 1366, height: 768 });
	/** This part of the page as a picture, when it no longer changes. */
	const part = async (from: Tab, what: string): Promise<string> => {
		for (let last = "", end = Date.now() + 60_000; ; await sleep(1500)) {
			const clip = await from.p.evaluate(`(() => { const { x, y, width, height } = document.querySelector(${JSON.stringify(what)}).getBoundingClientRect(); return { x, y, width, height }; })()`);
			const now = (await (from.p as unknown as { screenshot(o: object): Promise<Buffer> }).screenshot({ clip })).toString("base64");
			if (now === last || Date.now() > end) return now;
			last = now;
		}
	};
	const themes = ["light", "dark"], shown: string[] = [], got: string[] = [], bad: string[] = [];
	const theme = (colorScheme: string) => p.emulateMedia({ colorScheme, reducedMotion: "reduce" });
	await p.click("#setup-own");
	for (let at = await page(t); at !== "summary"; at = await page(t)) {
		if (at === "use") await p.click("label:has(input[name=use][value=desktop])");
		await p.click("#setup button.main");
		await until(t, `a page after ${at}`, `document.getElementById('setup').dataset.page !== ${JSON.stringify(at)}`, 10_000);
	}
	for (const c of themes) {
		await theme(c);
		await until(t, `the ${c} scene`, `!!document.querySelector(".rr-loaded") && [...document.querySelectorAll(".rr-face")].every((f) => f.dataset.path.includes("/${c}/"))`, 30_000);
		shown.push(await part(t, ".rr-desk"));
	}
	await theme("light");
	await p.click("#setup button.main");
	await ready(x, t);
	await p.click("#setup button.main");
	await t.waitRunning();
	await p.click("#m-desktop");
	await until(t, "the desktop", `!document.getElementById("desktop").hidden && document.querySelector("#desktop canvas")?.style.visibility === "visible"`, 90_000);
	// The bar and the icons come some seconds after the screen.
	await sleep(8000);
	for (const c of themes) {
		await theme(c);
		await sleep(3000);
		got.push(await part(t, "#desktop canvas"));
	}
	for (const [i, c] of themes.entries()) {
		const r = await p.evaluate(`${PAIR}(${JSON.stringify(shown[i])}, ${JSON.stringify(got[i])})`) as { same: number; picture: string };
		writeFileSync(join(dir, `desktop-${c}.png`), Buffer.from(r.picture, "base64"));
		x.note(`${c}: the picture in setup and the desktop share ${Math.round(r.same * 100)}% of their colours`);
		if (r.same < 0.35) bad.push(`${c}: ${Math.round(r.same * 100)}%`);
	}
	if (bad.length) throw new Error(`the desktop is not the one that setup shows (at least 35% of the colours): ${bad.join(", ")}. Look at desktop-*.png in ${dir}`);
}

await main({ pages: { run: look }, desktop: { run: desktop } });
