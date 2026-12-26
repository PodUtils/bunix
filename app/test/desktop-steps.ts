// SPDX-License-Identifier: 0BSD
// What the cases of desktop.ts share: a Linux with a desktop from setup, its
// editor, the start menu, and the text that the user typed.

import type { Bench } from "./case.ts";
import { open, page, ready as installed, until as setupUntil } from "./setup-steps.ts";
import { sleep, type Tab } from "./site.ts";

export const until = async (what: string, fn: () => Promise<unknown>, ms = 60_000): Promise<void> => {
	for (const end = Date.now() + ms; !(await fn().catch(() => false));) {
		if (Date.now() > end) throw new Error(`waited ${ms} ms for: ${what}`);
		await sleep(100);
	}
};
export const SCREEN = "document.querySelector('#desktop canvas')";
/** The desktop is there: nothing lies over its picture. */
export const ready = (t: Tab) => until("the desktop", () => t.p.evaluate(`!document.getElementById("desktop").hidden && ${SCREEN}?.style.visibility === "visible" && [...document.querySelectorAll("#desktop .dw-cover")].every((c) => getComputedStyle(c).display === "none")`), 180_000);
export const shot = async (t: Tab, name: string) => void (process.env.SHOT && await t.p.screenshot({ path: `${process.env.SHOT}/app-${name}.png` }));
/** What the user sees is not one colour. */
export async function picture(t: Tab, x: Bench, what: string): Promise<void> {
	const png = await t.p.screenshot({}) as Buffer;
	x.ok(png.length > 9000, `${what}: the picture has only ${png.length} bytes`);
	// The terminal bar alone can make a large screenshot even when the guest has drawn only its background.
	await until(`colours on the desktop ${what}`, () => t.p.evaluate(`(() => {
		const c = document.querySelector("#desktop canvas");
		const ctx = new OffscreenCanvas(256, 128).getContext("2d");
		ctx.drawImage(c, 0, 0, 256, 128);
		return new Set(new Uint32Array(ctx.getImageData(0, 0, 256, 128).data.buffer)).size > 30;
	})()`));
}

export const FILE = "/home/user/letter.txt", RUN = "/usr/lib/podos/web-desktop run --";
/** All lines that the user typed. */
export const typed = new WeakMap<Bench, string>();
/** Save with Ctrl+S. The file has all that the user typed: nothing lost, nothing two times. */
export async function saved(t: Tab, x: Bench): Promise<void> {
	await t.p.keyboard.press("Control+s");
	await contents(t, x);
}

export async function contents(t: Tab, x: Bench): Promise<void> {
	let got = "";
	await until("the text in the file", async () => (got = (await t.sh(`cat ${FILE}`)).stdout) === typed.get(x), 20_000).catch(() => {});
	const want = typed.get(x)!;
	if (want.length < 4096) return x.eq(got, want, "the file");
	if (got !== want) {
		let at = 0;
		while (at < got.length && at < want.length && got[at] === want[at]) at++;
		throw new Error(`the file differs at character ${at}. Read ${got.length}, expected ${want.length}`);
	}
}
/** Type a line into the open editor. */
export async function write(t: Tab, x: Bench, line: string): Promise<void> {
	await t.p.keyboard.press("Control+End");
	await t.p.keyboard.type(line);
	await t.p.keyboard.press("Enter");
	typed.set(x, `${typed.get(x) ?? ""}${line}\n`);
	await saved(t, x);
}

/** Give the memory of the idle machine back. An event of the guest can cancel it, and then the page does it a little later. */
export async function park(t: Tab, x: Bench): Promise<void> {
	await until("the machine is parked", () => t.p.evaluate("bunix.session.machine.park({noJobs:true}).then(() => true, (e) => { if (e.code !== 'save-cancelled') throw e; return false; })"), 20_000);
	x.eq(await t.p.evaluate("bunix.session.machine.state"), "parked", "the machine");
}

/** A new Linux: the ready one of the site, or one that the user sets up with a desktop, on the layers that the page puts over the image. */
export async function linux(x: Bench, also: string[] = [], colorScheme: "light" | "dark" = "light", omit: readonly string[] = []): Promise<Tab> {
	if (!x.s.main.selections?.some((s) => s.features.includes("desktop"))) return x.first();
	const t = await open(x);
	await (t.p as unknown as { emulateMedia(o: object): Promise<void> }).emulateMedia({ colorScheme });
	await t.p.click("#setup-own");
	for (let was = "welcome"; ;) {
		await setupUntil(t, `a page after ${was}`, `document.getElementById("setup").dataset.page !== ${JSON.stringify(was)}`, 20_000);
		if ((was = await page(t)) === "progress") break;
		if (was === "use") await t.p.click("#use-desktop");
		if (was === "features") {
			for (const id of [...also, ...omit]) {
				const checked = await t.p.evaluate<boolean, string>((name) => (document.getElementById("feature-" + name) as HTMLInputElement).checked, id);
				if (checked !== also.includes(id)) await t.p.click(`#feature-${id}`);
			}
		}
		await t.p.click("#setup button.main");
	}
	await installed(x, t);
	await t.p.click("#setup button.main");
	await t.waitRunning();
	const features = await t.p.evaluate("bunix.record.features") as string[];
	x.ok(features.includes("desktop"), `setup gave no desktop, but: ${features}`);
	x.note(`from setup: ${features.join(", ")}; layers: ${(await t.must("cat /usr/lib/kw-layer/id-*")).trim().split("\n").join(", ")}`);
	return t;
}

export const title = async (t: Tab): Promise<string> => (await t.sh("DISPLAY=:0 timeout 3 icesh -f getWindowTitle", "user", 5000)).stdout.trim();
export interface Mouse { click(x: number, y: number): Promise<void> }
/** The start button on the page. The taskbar says where it is; the simple look has it at the left end. */
export async function startButton(t: Tab): Promise<{ x: number; y: number; look: boolean }> {
	// An image with the look must show it, unless the user has chosen the simple one.
	const look = (await t.sh("test -x /usr/bin/web-desktop-shell && ! test -e /etc/systemd/user/web-desktop-shell.service")).exitCode === 0;
	let said: number[] = [];
	if (look) await until("the taskbar of the look", async () => (said = (await t.sh("DISPLAY=:0 web-desktop-shell where", "user", 5000)).stdout.trim().split(/\s+/).map(Number)).length === 4, 20_000);
	const [x, y, w, h] = said, at = await t.p.evaluate(`(({ left, bottom, top, width }, w) => ({ left, bottom, top, k: width / w }))(${SCREEN}.getBoundingClientRect(), ${SCREEN}.width)`) as { left: number; bottom: number; top: number; k: number };
	return h ? { x: at.left + (x! + w! / 2) * at.k, y: at.top + (y! + h / 2) * at.k, look: true } : { x: at.left + 35, y: at.bottom - 16, look: false };
}
/** At the first start the desktop shows a note. The user reads it, and it never comes again. */
export async function readNote(t: Tab, x: Bench): Promise<void> {
	const b = await startButton(t), told = "cat ~/.config/bunix/look.conf 2>/dev/null";
	if (!b.look || /^welcome 0/m.test((await t.sh(told, "user")).stdout)) return;
	// On a busy PC the taskbar draws it some time after the desktop is there.
	let where = "";
	await until("the note of the first start", async () => (where = (await t.sh("DISPLAY=:0 web-desktop-shell where note", "user")).stdout.trim()));
	await shot(t, "note");
	const [nx, ny, nw, nh] = where.split(/\s+/).map(Number), at = await t.p.evaluate(`(({ left, top, width }, w) => ({ left, top, k: width / w }))(${SCREEN}.getBoundingClientRect(), ${SCREEN}.width)`) as { left: number; top: number; k: number };
	await (t.p as unknown as { mouse: Mouse }).mouse.click(at.left + (nx! + nw! / 2) * at.k, at.top + (ny! + nh! / 2) * at.k);
	await until("the note is gone", async () => /^welcome 0/m.test((await t.sh(told, "user")).stdout), 5000);
	x.note("the note of the first start: read");
}
/** With the mouse: the start button, then a program of its menu. The user closes it again, and has the editor back. */
export async function fromTheMenu(t: Tab, x: Bench): Promise<void> {
	const was = await title(t), b = await startButton(t), t0 = Date.now();
	await (t.p as unknown as { mouse: Mouse }).mouse.click(b.x, b.y);
	await sleep(1500);
	await shot(t, "menu");
	// The menu of the look finds a program by its name. The simple one has its first program marked.
	if (b.look) {
		const there = (await t.must("cut -f1 /var/lib/podos/web-programs")).split("\n");
		await t.p.keyboard.type(there.includes("firefox-esr") ? "firefox" : "files");
		await sleep(500);
	}
	await t.p.keyboard.press("Enter");
	let now = "";
	await until("a program from the start menu", async () => (now = await title(t)) !== "" && now !== was, 120_000);
	// A window has its title before anything is in it.
	const place = /(\d+)x(\d+)\+(\d+)\+(\d+)/.exec((await t.sh("DISPLAY=:0 timeout 3 icesh -f getGeometry", "user", 5000)).stdout)?.slice(1).map(Number);
	x.ok(place, "the window has no place");
	await until("the program draws its window", () => t.p.evaluate(`((w, h, left, top) => {
		const ctx = new OffscreenCanvas(256, 128).getContext("2d");
		ctx.drawImage(${SCREEN}, left, top, w, h, 0, 0, 256, 128);
		return new Set(new Uint32Array(ctx.getImageData(0, 0, 256, 128).data.buffer)).size > 30;
	})(${place})`), 120_000);
	x.note(`from the start menu: "${now}" after ${Date.now() - t0} ms`);
	await shot(t, "from-the-menu");
	await sleep(2000);
	await t.p.keyboard.press("Alt+F4");
	await until("the editor again", async () => (await title(t)) === was, 30_000);
}
