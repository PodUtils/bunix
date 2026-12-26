// SPDX-License-Identifier: 0BSD
// The installed desktop against the photographs that setup shows (the cases
// "picture" and "picture-dark" of desktop.ts).

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Bench } from "./case.ts";
import { SCREEN, linux, readNote, ready, shot, until } from "./desktop-steps.ts";
import { PROMPT, sleep, type Tab } from "./site.ts";

const PHOTOS = join(import.meta.dirname, "../../design/scene/photos");
interface Part { id: string; x: number; y: number; w: number; h: number }
/** The desktop gets this many points. The bar of the page can still get another height (what it says about the memory and the line becomes shorter), so the size must hold for a while. */
async function screenOf(t: Tab, width: number, height: number): Promise<void> {
	const size = () => t.p.evaluate(`(({ width, height }) => [innerWidth, innerHeight, Math.round(width), Math.round(height)])(document.querySelector("#desktop [role=application]").getBoundingClientRect())`) as Promise<[number, number, number, number]>;
	for (let held = 0, i = 0; held < 8; i++) {
		if (i > 60) throw new Error(`the desktop does not get ${width} x ${height}, but ${await size()}`);
		const [w, h, bw, bh] = await size(), right = bw === width && bh === height;
		if (!right) await t.p.setViewportSize({ width: w + width - bw, height: h + height - bh });
		held = right && await t.p.evaluate(`${SCREEN}.width === ${width} && ${SCREEN}.height === ${height}`) ? held + 1 : 0;
		await sleep(500);
	}
}
/**
 * What setup shows is what opens. Setup lays its photographs on a screen of 800 x 500 points (design/scene/photos/parts.json). The real desktop
 * gets that size, and its icons and its dock are compared with their photographs, point by point. The photograph of the wallpaper has all of it,
 * and a small screen shows only a part. One of 1920 x 1080 shows the whole width and all but a strip above and below: so the desktop gets that
 * size for it. The clock shows another time. On a dark page setup shows the dark desktop, and that one must open.
 */
export async function asInSetup(x: Bench, theme: "light" | "dark"): Promise<void> {
	// Setup's photograph of the dock has Firefox and Writer.
	const t = await linux(x, ["browser", "office"], theme);
	await t.waitText(PROMPT);
	await t.p.click("#m-desktop");
	await ready(t);
	await readNote(t, x);
	const parts = (JSON.parse(readFileSync(join(PHOTOS, "parts.json"), "utf8")) as Record<string, Part[]>)["debian-desktop"]!, bad: string[] = [];
	/** The share of the points that clearly have another colour. Where the photograph is clear nothing counts, and `hidden` are places with other things. */
	const compare = async (id: string, screen?: Omit<Part, "id">, strip = 0, hidden: Omit<Part, "id">[] = []) => {
		const p = parts.find((q) => q.id === id)!, file = join(PHOTOS, `debian-${theme}-1x-${id}.webp`);
		x.ok(p && existsSync(file), `setup has no ${theme} photograph of: ${id}`);
		const other = await t.p.evaluate(`(async () => {
			const photo = await createImageBitmap(await (await fetch("data:image/webp;base64,${readFileSync(file).toString("base64")}")).blob()), strip = ${strip}, w = photo.width, h = photo.height - 2 * strip, hidden = ${JSON.stringify(hidden)};
			const at = ${JSON.stringify(screen ?? null)} ?? { x: ${Math.floor(p.x)}, y: ${Math.floor(p.y)}, w, h };
			const read = (draw) => { const c = new OffscreenCanvas(w, h).getContext("2d"); c.imageSmoothingQuality = "high"; draw(c); return c.getImageData(0, 0, w, h).data; };
			const want = read((c) => c.drawImage(photo, 0, strip, w, h, 0, 0, w, h)), got = read((c) => c.drawImage(${SCREEN}, at.x, at.y, at.w, at.h, 0, 0, w, h));
			// How much brighter each counted point is than the photograph, in three colours.
			const counts = (x, y) => x >= 0 && y >= 0 && x < w && y < h && want[(y * w + x) * 4 + 3] >= 250 && !hidden.some((r) => x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h);
			const more = new Float32Array(w * h * 3), counted = new Uint8Array(w * h);
			let all = 0, other = 0;
			for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) if (counts(x, y)) {
				counted[i] = 1, all++;
				for (let k = 0; k < 3; k++) more[i * 3 + k] = got[i * 4 + k] - want[i * 4 + k];
			}
			// The photographs of the icons are larger ones made smaller, so an edge is a little darker on one side and brighter on the other. Over nine points that is nothing.
			for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) if (counted[i]) {
				const sum = [0, 0, 0];
				for (let b = Math.max(0, y - 1); b <= Math.min(h - 1, y + 1); b++) for (let a = Math.max(0, x - 1); a <= Math.min(w - 1, x + 1); a++) for (let k = 0; k < 3; k++) sum[k] += more[(b * w + a) * 3 + k];
				if (Math.max(...sum.map(Math.abs)) > 40 * 9) other++;
			}
			return all > 1000 ? other / all : 1;
		})()`) as number;
		x.note(`${id}: ${(100 * other).toFixed(1)} % of the points differ from the photograph in setup`);
		if (other > 0.01) bad.push(`${id} (${(100 * other).toFixed(0)} %)`);
	};
	await screenOf(t, 800, 500);
	await shot(t, `as-in-setup-${theme}`);
	await compare("icons");
	await compare("dock");
	await screenOf(t, 1920, 1080);
	await shot(t, `as-in-setup-wall-${theme}`);
	// On that screen the icons are at the upper left, and the dock and the clock at the bottom.
	await compare("wall", { x: 0, y: 0, w: 1920, h: 1080 }, 25, [{ x: 0, y: 0, w: 60, h: 180 }, { x: 0, y: 420, w: 800, h: 30 }]);
	x.eq(bad, [], "what opens is not what setup shows");
}

/** The edge of the open note must match the wallpaper at the new screen size. */
export async function noteResize(x: Bench, theme: "light" | "dark"): Promise<void> {
	const t = await linux(x, [], theme);
	await t.waitText(PROMPT);
	await t.p.setViewportSize({ width: 860, height: 680 });
	await t.p.click("#m-desktop");
	await ready(t);
	const where = () => t.must("DISPLAY=:0 web-desktop-shell where note", "user");
	await until("the welcome note", where);
	await t.p.setViewportSize({ width: 1000, height: 720 });
	await until("the resized guest screen", () => t.p.evaluate(`${SCREEN}.width === 1000`));
	const [left, top, width] = (await where()).trim().split(/\s+/).map(Number);
	const scale = width! / 104;
	// The last two columns of the note lie beyond its shadow. Use the button to locate them.
	const right = left! + width! + Math.round(52 * scale);
	const sample = (x: number, width: number) => t.p.evaluate(`(() => {
		const c = new OffscreenCanvas(${width}, 32).getContext("2d");
		c.drawImage(${SCREEN}, ${x}, ${top}, ${width}, 32, 0, 0, ${width}, 32);
		return Array.from(new Uint32Array(c.getImageData(0, 0, ${width}, 32).data.buffer));
	})()`) as Promise<number[]>;
	await shot(t, `resize-note-${theme}`);
	const edge = await sample(right - 2, 2), button = await sample(left! + 8, 8);
	await readNote(t, x);
	await until("the desktop repaints the button", async () => {
		const uncovered = await sample(left! + 8, 8);
		return uncovered.some((pixel, i) => pixel !== button[i]);
	});
	const wall = await sample(right - 2, 2);
	x.eq(edge.filter((pixel, i) => pixel !== wall[i]).length, 0, "stale wallpaper pixels at the note edge");
}
