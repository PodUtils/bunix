// SPDX-License-Identifier: 0BSD
// Check the visible click target after a width change.
import { main, type Bench } from "./case.ts";
import { linux, ready, SCREEN, until } from "./desktop-steps.ts";
import { installReviewShell } from "./desktop-review-shell.ts";
import { PROMPT, type Tab } from "./site.ts";

async function button(t: Tab): Promise<number[]> {
	const line = await t.must("DISPLAY=:0 web-desktop-shell where note", "user");
	const box = line.split(/\s+/).map(Number);
	if (box.length !== 4 || !box.every(Number.isFinite)) throw new Error("bad note coordinates");
	return box;
}

async function check(x: Bench, big: boolean): Promise<void> {
	const t = await linux(x);
	await t.waitText(PROMPT);
	await installReviewShell(t);
	if (big) await t.p.evaluate("localStorage.setItem('bunix.desktop', JSON.stringify({size:'big'}))");
	await t.p.setViewportSize({ width: 900, height: 780 });
	await t.p.click("#m-desktop");
	await ready(t);
	const bw = big ? 130 : 104;
	await until("the note at the selected text size", async () => (await button(t))[2] === bw);
	const start = await button(t);
	const narrow = big ? 320 : 392;
	await t.p.setViewportSize({ width: narrow, height: 720 });
	await until("the new guest screen", () => t.p.evaluate(`${SCREEN}.width === ${narrow}`));
	await until("the note moves", async () => (await button(t))[0] !== start[0]);
	const [left, top, w, h] = await button(t);
	const visible = Math.max(0, Math.min(narrow, left! + w!) - Math.max(0, left!));
	console.log(`Screen ${narrow}, button x=${left} y=${top} w=${w} h=${h}, visible width ${visible}`);
	// Widen the same guest to rule out a missing note or a broken mouse.
	if (!visible) {
		await t.p.setViewportSize({ width: 900, height: 780 });
		await until("the original note position", async () => (await button(t))[0] === start[0]);
	}
	const [nx, ny, nw, nh] = await button(t);
	const rect = await t.p.evaluate(`(() => { const r = ${SCREEN}.getBoundingClientRect(); return [r.left, r.top, ${SCREEN}.width]; })()`) as number[];
	const mid = (Math.max(0, nx!) + Math.min(rect[2]!, nx! + nw!)) / 2;
	const mouse = (t.p as unknown as { mouse: { click(x: number, y: number): Promise<void> } }).mouse;
	await mouse.click(rect[0]! + mid, rect[1]! + ny! + nh! / 2);
	await until("the click dismisses the note", async () => /^welcome 0/m.test(await t.must("cat ~/.config/bunix/look.conf", "user")));
	await t.p.setViewportSize({ width: 700, height: 660 });
	await until("the guest resizes after dismissal", () => t.p.evaluate(`${SCREEN}.width === 700`));
	x.eq((await t.sh("DISPLAY=:0 web-desktop-shell where note", "user")).exitCode, 1, "a dismissed note returned");
	console.log("Click dismissed the note. A further resize kept it closed.");
	x.ok(visible > 0, "the screen has no pixel of Got it");
}

await main({
	"phone-click": { run: (x) => check(x, false) },
	"large-text-click": { run: (x) => check(x, true) },
});
