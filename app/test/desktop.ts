// SPDX-License-Identifier: 0BSD
// The desktop in the real page, as a user has it: the button "Start desktop",
// work in it, and each way in which it goes away and comes back.
//
//   node app/test/desktop.ts [CASE...]
//
// OUT is a site that offers a desktop in setup, as app/build.sh makes it with
// LAYERS: then the Linux of each case comes out of setup, where the user
// chose the desktop. Or it is a site whose image has the desktop: app/build.sh
// page with DESKTOP=(desktop/build.sh part), such an IMAGE, and
// MEMORY_MIB=1024. SHOT: a directory for pictures.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { main, type Bench } from "./case.ts";
import { open, page, ready as installed, until as setupUntil } from "./setup-steps.ts";
import { PROMPT, sleep, type Tab } from "./site.ts";

const until = async (what: string, fn: () => Promise<unknown>, ms = 60_000): Promise<void> => {
	for (const end = Date.now() + ms; !(await fn().catch(() => false));) {
		if (Date.now() > end) throw new Error(`waited ${ms} ms for: ${what}`);
		await sleep(100);
	}
};
const SCREEN = "document.querySelector('#desktop canvas')";
/** The desktop is there: nothing lies over its picture. */
const ready = (t: Tab) => until("the desktop", () => t.p.evaluate(`!document.getElementById("desktop").hidden && ${SCREEN}?.style.visibility === "visible" && [...document.querySelectorAll("#desktop .dw-cover")].every((c) => getComputedStyle(c).display === "none")`), 180_000);
const shot = async (t: Tab, name: string) => void (process.env.SHOT && await t.p.screenshot({ path: `${process.env.SHOT}/app-${name}.png` }));
/** What the user sees is not one colour. */
async function picture(t: Tab, x: Bench, what: string): Promise<void> {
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

const FILE = "/home/user/letter.txt", RUN = "/usr/lib/podos/web-desktop run --";
/** All lines that the user typed. */
const typed = new WeakMap<Bench, string>();
/** Save with Ctrl+S. The file has all that the user typed: nothing lost, nothing two times. */
async function saved(t: Tab, x: Bench): Promise<void> {
	await t.p.keyboard.press("Control+s");
	await contents(t, x);
}

async function contents(t: Tab, x: Bench): Promise<void> {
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
async function write(t: Tab, x: Bench, line: string): Promise<void> {
	await t.p.keyboard.press("Control+End");
	await t.p.keyboard.type(line);
	await t.p.keyboard.press("Enter");
	typed.set(x, `${typed.get(x) ?? ""}${line}\n`);
	await saved(t, x);
}

/** Give the memory of the idle machine back. An event of the guest can cancel it, and then the page does it a little later. */
async function park(t: Tab, x: Bench): Promise<void> {
	await until("the machine is parked", () => t.p.evaluate("bunix.session.machine.park({noJobs:true}).then(() => true, (e) => { if (e.code !== 'save-cancelled') throw e; return false; })"), 20_000);
	x.eq(await t.p.evaluate("bunix.session.machine.state"), "parked", "the machine");
}

/** A new Linux: the ready one of the site, or one that the user sets up with a desktop, on the layers that the page puts over the image. */
async function linux(x: Bench, also: string[] = [], colorScheme: "light" | "dark" = "light"): Promise<Tab> {
	if (!x.s.main.selections?.some((s) => s.features.includes("desktop"))) return x.first();
	const t = await open(x);
	await (t.p as unknown as { emulateMedia(o: object): Promise<void> }).emulateMedia({ colorScheme });
	await t.p.click("#setup-own");
	for (let was = "welcome"; ;) {
		await setupUntil(t, `a page after ${was}`, `document.getElementById("setup").dataset.page !== ${JSON.stringify(was)}`, 20_000);
		if ((was = await page(t)) === "progress") break;
		if (was === "use") await t.p.click("#use-desktop");
		if (was === "features") for (const id of also) if (!await t.p.evaluate(`document.getElementById("feature-${id}").checked`)) await t.p.click(`#feature-${id}`);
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

const title = async (t: Tab): Promise<string> => (await t.sh("DISPLAY=:0 timeout 3 icesh -f getWindowTitle", "user", 5000)).stdout.trim();
interface Mouse { click(x: number, y: number): Promise<void> }
/** The start button on the page. The taskbar says where it is; the simple look has it at the left end. */
async function startButton(t: Tab): Promise<{ x: number; y: number; look: boolean }> {
	// An image with the look must show it, unless the user has chosen the simple one.
	const look = (await t.sh("test -x /usr/bin/web-desktop-shell && ! test -e /etc/systemd/user/web-desktop-shell.service")).exitCode === 0;
	let said: number[] = [];
	if (look) await until("the taskbar of the look", async () => (said = (await t.sh("DISPLAY=:0 web-desktop-shell where", "user", 5000)).stdout.trim().split(/\s+/).map(Number)).length === 4, 20_000);
	const [x, y, w, h] = said, at = await t.p.evaluate(`(({ left, bottom, top, width }, w) => ({ left, bottom, top, k: width / w }))(${SCREEN}.getBoundingClientRect(), ${SCREEN}.width)`) as { left: number; bottom: number; top: number; k: number };
	return h ? { x: at.left + (x! + w! / 2) * at.k, y: at.top + (y! + h / 2) * at.k, look: true } : { x: at.left + 35, y: at.bottom - 16, look: false };
}
/** At the first start the desktop shows a note. The user reads it, and it never comes again. */
async function readNote(t: Tab, x: Bench): Promise<void> {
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
async function fromTheMenu(t: Tab, x: Bench): Promise<void> {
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

async function begin(x: Bench, parked = false): Promise<{ t: Tab; pid: string }> {
	const t = await linux(x);
	await t.waitRunning();
	await t.waitText(PROMPT);
	x.eq(await t.p.evaluate("document.getElementById('m-desktop').hidden"), false, "the button is hidden");
	if (parked) await park(t, x);
	const t0 = Date.now();
	await t.p.click("#m-desktop");
	await ready(t);
	x.note(`click on "Start desktop" to the desktop: ${Date.now() - t0} ms`);
	await shot(t, "start");
	await picture(t, x, "after the start");
	await readNote(t, x);
	await shot(t, "desktop");
	await t.must(`touch ${FILE} && test -w ${FILE}`, "user");
	await t.must(`${RUN} l3afpad ${FILE}`);
	// Without a target icesh can wait for a click. The active editor has the name of our file.
	let title = "";
	await until("the editor has focus", async () => {
		const r = await t.sh("DISPLAY=:0 icesh -f getWindowTitle", "user", 3000);
		title = r.stdout.trim() || r.stderr.trim();
		return r.exitCode === 0 && title.includes("letter.txt");
	}).catch((e: Error) => { throw new Error(`${e.message}. Active window: ${title}`); });
	await write(t, x, "written in the first session");
	return { t, pid: await t.must("pgrep l3afpad") };
}

/** What the user sees: "desktop", "terminal", or "both" and "none", which must never be. The button names the other one. */
const seen = (t: Tab): Promise<string> => t.p.evaluate(`((d, e) => (d ? e ? "both" : "desktop" : e ? "terminal" : "none") + ", " + document.getElementById("m-desktop").textContent)(...["desktop", "term"].map((i) => document.getElementById(i).checkVisibility()))`);
/** After a return: the same program, the keyboard, and the picture. The last visit ended in the desktop, so nobody clicks. */
async function goesOn(t: Tab, x: Bench, pid: string, line: string): Promise<void> {
	const r = await t.waitRunning();
	x.eq(r.how, "resumed", `the machine: ${JSON.stringify(r.why)}`);
	const t0 = Date.now();
	// Who types at once does not wait for the picture: the letters wait for the desktop.
	await until("the place of the desktop", async () => await seen(t) === "desktop, Terminal");
	await t.p.keyboard.type("at once ");
	typed.set(x, `${typed.get(x) ?? ""}at once `);
	await ready(t);
	x.note(`${line}: ready after ${Math.round(r.readyMs)} ms, the desktop came by itself ${Date.now() - t0} ms later`);
	x.eq(await seen(t), "desktop, Terminal", line);
	x.eq(await t.must("pgrep l3afpad"), pid, "the editor is the same process");
	await picture(t, x, line);
	await write(t, x, line);
	await shot(t, line.replaceAll(" ", "-"));
}

const reload = async (t: Tab, x: Bench): Promise<void> => {
	const born = () => t.p.evaluate<number, void>("performance.timeOrigin"), first = await born();
	await leave(t, x, () => t.p.evaluate("(setTimeout(() => location.reload(), 0), 0)"), async () => await born().catch(() => first) !== first);
};
const stays = async (t: Tab, x: Bench, why: string): Promise<void> => {
	await sleep(5000);
	x.eq(await seen(t), "terminal, Start desktop", why);
};
/** Counts the pictures of a new page in which the terminal of a Linux that runs is on the screen. */
const FLASHES = `(() => {
	globalThis.flashes = 0;
	const look = () => { if (document.body?.dataset.view === "machine" && document.getElementById("term")?.checkVisibility()) flashes++; requestAnimationFrame(look); };
	look();
})()`;
const notice = (t: Tab): Promise<string> => t.p.evaluate("document.getElementById('notice').hidden ? '' : document.getElementById('notice').dataset.id + ': ' + document.getElementById('notice-text').textContent");
/** The terminal takes what the user types. */
const works = async (t: Tab, word: string): Promise<void> => {
	await t.type(`echo ${word} | tr a-z A-Z`);
	await t.waitText(new RegExp(`\\n${word.toUpperCase()}\\n`));
};

/**
 * Reload or close the tab as a careful user does. A slow PC does not always
 * finish its save in the moment that a browser gives a page (app/src/leaving.ts).
 * Then the browser asks, the user stays, and goes a little later.
 */
async function leave(t: Tab, x: Bench, go: () => Promise<unknown>, left: () => Promise<boolean>): Promise<void> {
	x.b.stays = true;
	try {
		for (let i = 0; i < 8; i++) {
			const asked = x.b.asked;
			await go();
			for (const end = Date.now() + 15_000; x.b.asked === asked && Date.now() < end; await sleep(50)) if (await left()) return void (i && x.note(`the browser asked ${i} times before the tab could go`));
			await sleep(3000);
		}
	} finally {
		x.b.stays = false;
	}
	throw new Error("the page asked to stay each time");
}

/** The first save must include the paste and later typing, even if the editor was stopped. */
async function replaceDuringSave(x: Bench, paragraph: string): Promise<void> {
	const { t, pid } = await begin(x);
	await t.p.context().grantPermissions(["clipboard-read", "clipboard-write"]);
	await t.p.keyboard.type("replace");
	await t.p.keyboard.press("Control+Shift+ArrowLeft");
	await t.p.keyboard.press("Control+c");
	await until("the selected word", () => t.p.evaluate("navigator.clipboard.readText().then(s => s === 'replace')"));
	await t.p.evaluate((s) => navigator.clipboard.writeText(s), paragraph);
	await t.must("pkill -STOP -x l3afpad");
	await t.p.evaluate(`(async () => {
		const m = bunix.session.machine;
		document.addEventListener("paste", () => { document.body.dataset.pasteState = m.state; }, { once: true, capture: true });
		await m.suspend();
	})()`);
	await t.p.keyboard.press("Control+v");
	x.eq(await t.p.evaluate("document.body.dataset.pasteState"), "suspended", "the browser delivered the paste between workers");
	await t.p.evaluate("bunix.session.machine.resume()");
	await t.p.keyboard.type(" tail");
	typed.set(x, `${typed.get(x)}${paragraph} tail`);
	await t.p.keyboard.press("Control+s");
	try {
		await until("input waits for the stopped editor", () => t.p.evaluate(
			`document.querySelector("#desktop .dw-note")?.textContent === "Linux is busy. Your input is waiting."`));
	} finally {
		await t.must("pkill -CONT -x l3afpad");
	}
	await contents(t, x);
	x.eq(await t.must("pgrep l3afpad"), pid, "the editor is the same process");
}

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
async function asInSetup(x: Bench, theme: "light" | "dark"): Promise<void> {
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

await main({
	/** The desktop looks as in the picture beside setup, after a setup on a light page and on a dark one. */
	picture: { run: (x) => asInSetup(x, "light") },
	"picture-dark": { run: (x) => asInSetup(x, "dark") },
	/** Start, a program from the menu, work, terminal and back, reload, a new browser, a killed browser. */
	desktop: { async run(x) {
		let { t, pid } = await begin(x);
		await fromTheMenu(t, x);
		const width = await t.p.evaluate<number, void>(`${SCREEN}.width`);
		await t.p.setViewportSize({ width: 1136, height: 740 });
		await until("the guest changes its screen size", () => t.p.evaluate(`${SCREEN}.width !== ${width}`));
		x.eq(await t.p.evaluate(`[...document.querySelectorAll("#desktop .dw-cover")].every(c => getComputedStyle(c).display === "none")`), true, "a resize leaves the desktop uncovered");
		// The terminal, and the desktop again.
		await t.p.click("#m-desktop");
		x.eq(await t.p.evaluate("document.getElementById('term').hidden"), false, "the terminal");
		await t.p.click("#m-desktop");
		await write(t, x, "after a look at the terminal");

		await reload(t, x);
		await goesOn(t, x, pid, "after a reload");

		// Let Chromium close the tab as a user does. Closing the automation context skips the page's unload events.
		await leave(t, x, () => t.p.close({ runBeforeUnload: true }), async () => !x.b.ctx.pages().includes(t.p));
		await x.b.close();
		await x.browser();
		await (x.b.ctx as unknown as { addInitScript(s: string): Promise<void> }).addInitScript(FLASHES);
		t = await x.tab();
		await goesOn(t, x, pid, "in a new browser");
		x.eq(await t.p.evaluate("flashes"), 0, "the terminal does not flash up before the desktop");

		// A process kill has no unload event. Recover the last completed save in a new browser.
		await t.p.evaluate("bunix.session.sleep()");
		x.b.kill("browser");
		await x.b.gone();
		await x.b.close();
		await x.browser();
		// Edge brings the old tab back by itself after a kill, and Linux goes on in that one.
		t = await open(x, "kill");
		await goesOn(t, x, pid, "after a browser kill");
	} },
	/** A visit begins where the last one ended: in the desktop, also when Linux starts from its disk or comes from another tab, or in the terminal. */
	back: { async run(x) {
		const { t, pid } = await begin(x), OWN = '{"muted":true}';
		// The desktop keeps the settings of the user in the same place.
		await t.p.evaluate(`localStorage.setItem("bunix.desktop", ${JSON.stringify(OWN)})`);
		await t.p.click("#m-desktop");
		x.eq(await seen(t), "terminal, Desktop", "the user went to the terminal");
		await reload(t, x);
		await t.waitRunning();
		await stays(t, x, "the last visit ended in the terminal");
		await works(t, "one");

		// Who types before Linux is there wants the terminal, and the desktop does not take it away.
		await t.p.click("#m-desktop");
		await ready(t);
		await reload(t, x);
		await t.waitFor("!!globalThis.bunixKeys && document.body.dataset.view !== 'machine'");
		await t.p.keyboard.type("echo typed early | tr a-z A-Z");
		x.eq(await t.view() === "machine", false, "typed before Linux was ready");
		await t.waitRunning();
		await stays(t, x, "the user types into the terminal");
		await t.p.keyboard.press("Enter");
		await t.waitText(/\nTYPED EARLY\n/);
		await reload(t, x);
		await t.waitRunning();
		await stays(t, x, "that visit ended in the terminal");

		// Another tab takes the machine, and its desktop with it.
		await t.p.click("#m-desktop");
		await ready(t);
		const b = await x.tab();
		await b.waitView("other");
		await b.p.click("#take");
		await goesOn(b, x, pid, "in the other tab");
		await t.waitView("other");
		await t.p.close();

		// Turned off by the user: the desktop starts anew, and nobody has lost anything.
		await b.p.click("#m-off");
		await b.p.click("#ask-yes");
		await b.waitView("off", 60_000);
		await b.p.reload();
		await b.mayStartAnew("the user turned it off");
		await ready(b);
		x.eq([await seen(b), await notice(b), await b.must("pgrep l3afpad || true")], ["desktop, Terminal", "", ""], "a new desktop after a turn-off");
		await contents(b, x);

		// The saved memory is not there: the desktop starts anew, and the page says that the programs have ended.
		await sleep(2000);
		await b.p.evaluate("bunix.session.sleep()");
		const id = await b.p.evaluate("bunix.record.id") as string;
		await b.p.goto(`${x.s.url}site.json`);
		const gone = await b.p.evaluate(`(async () => {
			const gone = [], walk = async (dir, at) => { for await (const e of dir.values()) {
				if (e.kind === "directory") await walk(e, at + e.name + "/");
				else if (at.includes(${JSON.stringify(id)}) && /snap/.test(at + e.name)) { await dir.removeEntry(e.name); gone.push(at + e.name); }
			} };
			await walk(await (await navigator.storageBuckets.open("web-disk")).getDirectory(), "");
			return gone;
		})()`) as string[];
		x.ok(gone.length, `no saved memory of ${id} was there`);
		await b.p.goto(x.s.url);
		const r = await b.mayStartAnew("the test took its saved memory away");
		x.eq([r.how, r.why?.code], ["booted", "snapshot-none"], "Linux started from its disk");
		await ready(b);
		x.eq(await seen(b), "desktop, Terminal", "a new desktop");
		x.ok((await notice(b)).startsWith("cold: The tab closed before it could save your session."), `the page says what is lost: ${await notice(b)}`);
		await shot(b, "back-cold");
		x.eq(await b.p.evaluate("[localStorage.getItem('bunix.desktop'), Object.keys(JSON.parse(localStorage.getItem('bunix.seen'))).length]"), [OWN, 1], "the settings of the desktop stay");
	} },
	/** A desktop that does not come keeps nobody from the terminal. */
	"back-fails": { async run(x) {
		const { t } = await begin(x), S = "/usr/lib/podos/web-desktop";
		const breaks = (how: string) => t.must(`[ -e ${S}.good ] || cp -p ${S} ${S}.good; printf '#!/bin/sh\\n[ $1 != status ] || exit 3\\n${how}\\n' >${S}`);
		/** As after a visit in the desktop. */
		const again = async () => {
			await t.p.evaluate("localStorage.setItem('bunix.seen', JSON.stringify({ [bunix.record.id]: { misses: 0 } }))");
			// The page did not see what the test has written to the disk.
			await until("Linux is saved", () => t.p.evaluate("bunix.session.sleep().then(() => true, (e) => { if (e.code !== save-cancelled) throw e; return false; })"));
			await reload(t, x);
			await t.waitRunning();
		};
		const starts = () => until("the start of the desktop", async () => await seen(t) === "desktop, Terminal", 10_000);

		// It says that it cannot start.
		await breaks("echo broken >&2; exit 1");
		await again();
		await until("the words about it", async () => (await notice(t)).startsWith("desktop: "), 20_000);
		x.eq(await seen(t), "terminal, Start desktop", "a desktop that fails");
		await works(t, "two");
		await reload(t, x);
		await t.waitRunning();
		await stays(t, x, "the visit after that");
		x.eq(await notice(t), "", "no words about a desktop that nobody wanted");

		// It never says anything: the user goes to the terminal in the middle of the start.
		await breaks("sleep 1000");
		await again();
		await starts();
		await t.p.click("#m-desktop");
		x.eq(await seen(t), "terminal, Desktop", "the button works during a start");
		await works(t, "three");
		await reload(t, x);
		await t.waitRunning();
		await stays(t, x, "the user had gone to the terminal");

		// The user only closes the page, two times: the third visit begins in the terminal.
		await again();
		await starts();
		await reload(t, x);
		await t.waitRunning();
		await starts();
		await reload(t, x);
		await t.waitRunning();
		await stays(t, x, "after two visits without a desktop");
		await works(t, "four");
	} },
	/** The user types while the page saves the machine and gives its memory back, ten times. */
	busy: { async run(x) {
		const { t } = await begin(x), text = "the quick brown fox jumps over the lazy dog 0123456789 ";
		const worst: number[] = [];
		for (let i = 0; i < 10; i++) {
			const save = t.p.evaluate(`(async () => {
				const m = bunix.session.machine, count = m.compactions, t0 = performance.now();
				await bunix.session.keep("renew");
				if (m.compactions !== count + 1) throw new Error("the save did not replace the worker");
				return performance.now() - t0;
			})()`);
			for (const c of text) {
				await t.p.keyboard.press(c === " " ? "Space" : c);
				await sleep(50);
			}
			await t.p.keyboard.press("Enter");
			worst.push(await save as number);
			typed.set(x, `${typed.get(x) ?? ""}${text}\n`);
			await saved(t, x);
		}
		x.note(`ten saves with a new worker, ${Math.round(Math.max(...worst))} ms at most, while the user typed`);
		// This guest has only our idle editor. The desktop's first key must wake it without a terminal command.
		// Ctrl+S comes while the new worker connects: on Windows its Ctrl waits for an AltGr then.
		for (const c of "abcdefgh") {
			await park(t, x);
			await t.p.keyboard.press(c);
			await t.waitFor("bunix.session.machine.state === 'running'", 5000);
			typed.set(x, `${typed.get(x)}${c}`);
			await saved(t, x);
		}
	} },
	paste: { run: (x) => replaceDuringSave(x, "This paragraph arrived during a save.\nIt belongs in the editor exactly once.") },
	"paste-long": { run: (x) => replaceDuringSave(x, "Each row must arrive before the tail.\n".repeat(6600)) },
	/** Each drop names the file Linux actually created. */
	drop: { async run(x) {
		const { t } = await begin(x);
		for (const [text, name] of [["first", "photo.bin"], ["second", "photo (2).bin"]] as const) {
			await t.p.evaluate((s) => {
				const data = new DataTransfer();
				data.items.add(new File([s], "photo.bin"));
				document.querySelector('#desktop [role="application"]')!.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true }));
			}, text);
			await until("the completed drop", () => t.p.evaluate("document.querySelector('#desktop .dw-note')?.textContent.includes('is in Downloads in Linux.')"));
			x.eq(await t.must(`cat "$HOME/Downloads/${name}"`, "user"), text, "the received file");
			x.eq(await t.p.textContent("#desktop .dw-note"), `${name} is in Downloads in Linux.`, "the visible destination");
		}
		x.eq(await t.must('cat "$HOME/Downloads/photo.bin"', "user"), "first", "the first file stayed intact");
	} },
	/** A finger and a pen come to the programs as what they are. The first touch is still a click: it makes the device. */
	touch: { async run(x) {
		const { t } = await begin(x), cdp = await t.p.context().newCDPSession(t.p);
		const finger = async (...ways: [number, number][][]) => {
			const at = (i: number) => ways.map((w, id) => ({ x: w[i]![0], y: w[i]![1], id }));
			await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(0) });
			for (let i = 1; i < ways[0]!.length; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(i) });
			await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
		};
		const pen = (type: string, px: number, force: number) => cdp.send("Input.dispatchMouseEvent", { type, x: px, y: 300, force, buttons: force ? 1 : 0, button: type === "mouseMoved" ? "none" : "left", pointerType: "pen", clickCount: 1 });
		const device = (name: string) => until(name, async () => (await t.sh("DISPLAY=:0 xinput list --name-only", "user")).stdout.includes(name), 20_000);
		const events = async (name: string) => (await t.sh(`grep -c '(${name})' /tmp/xi`, "user")).stdout.trim();
		await finger([[300, 300]]);
		await device("web touch screen");
		await pen("mouseMoved", 300, 0);
		await device("web pen");
		await t.must(`${RUN} sh -c 'exec stdbuf -oL xinput test-xi2 --root >/tmp/xi'`);
		await until("the listener", async () => (await t.sh("test -e /tmp/xi && pgrep -x xinput", "user")).exitCode === 0, 10_000);
		await sleep(1000);
		await finger([[300, 300], [300, 320], [300, 340]]);
		await until("the end of the touch", async () => await events("RawTouchEnd") === "1", 10_000);
		x.eq(await events("RawTouchBegin"), "1", "one finger");
		await pen("mouseMoved", 310, 0);
		await pen("mousePressed", 320, 0.4);
		await pen("mouseMoved", 330, 0.6);
		await pen("mouseReleased", 330, 0);
		await device("web pen Pen");
		// The keyboard still belongs to the editor.
		await write(t, x, "after a finger and a pen");
	} },
	/** The end of the X server is said, and one click brings the desktop back. */
	crash: { async run(x) {
		const { t } = await begin(x, true);
		await t.must("pkill -KILL Xorg");
		await until("the message", () => t.p.evaluate(`[...document.querySelectorAll("#desktop .dw-cover button")].some((b) => b.offsetParent)`), 30_000);
		await shot(t, "ended");
		await t.p.click("#desktop .dw-cover button.main");
		await ready(t);
		await picture(t, x, "after the crash");
		x.match(await t.must(`cat ${FILE}`), /first session/);
	} },
});
