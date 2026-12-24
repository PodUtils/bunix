// SPDX-License-Identifier: 0BSD
// The first page and each step of setup, as a person sees them: on a laptop
// and on a phone, light and dark. It runs on the packed site, with all that a
// publication adds to the page. No text may lie on other text, nothing may be
// wider than the screen, and the mark keeps its form.
//
//   node test/look.ts
//
// PICTURES names a directory for the pictures. Somebody looks at them before a
// publication, and says so in the file SEEN there (scripts/own-record.mjs).
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { main, type Bench } from "./case.ts";
import { open, page } from "./setup-steps.ts";
import { sleep } from "./site.ts";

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

await main({ look: { run: look } });
