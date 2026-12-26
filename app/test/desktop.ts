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

import { main, type Bench } from "./case.ts";
import { asInSetup } from "./desktop-picture.ts";
import { FILE, RUN, SCREEN, contents, fromTheMenu, linux, park, picture, readNote, ready, saved, shot, title, typed, until, write } from "./desktop-steps.ts";
import { open } from "./setup-steps.ts";
import { PROMPT, sleep, type Tab } from "./site.ts";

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
		await until("the terminal", async () => await seen(t) === "terminal, Desktop");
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
		await until("the user went to the terminal", async () => await seen(t) === "terminal, Desktop");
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
		x.eq(await b.p.evaluate("[localStorage.getItem('bunix.desktop'), bunix.session.record.desktopView, JSON.parse(localStorage.getItem('bunix.seen'))[bunix.record.id].misses]"), [OWN, true, 0], "the settings of the desktop stay");
	} },
	/** A failed write of the view must leave the terminal usable and tell the user. */
	"view-write-fails": { async run(x) {
		const t = await linux(x, [], "light", ["browser"]);
		await t.waitText(PROMPT);
		await t.type("export PS1='$ '; clear");
		await t.p.click("#m-desktop");
		await ready(t);
		await t.p.evaluate(`(() => {
			const stored = Storage.prototype.setItem, save = bunix.session.set.bind(bunix.session);
			const full = () => { throw new DOMException("The drive is full", "QuotaExceededError"); };
			Storage.prototype.setItem = function(key, value) {
				return key === "bunix.seen" ? full() : stored.call(this, key, value);
			};
			bunix.session.set = async change => "desktopView" in change ? full() : save(change);
		})()`);
		await t.p.click("#m-desktop");
		await until("the terminal after a failed view write", async () => await seen(t) === "terminal, Desktop");
		await works(t, "usable");
		if (process.env.SHOT) {
			for (const colorScheme of ["light", "dark"] as const) {
				await (t.p as unknown as { emulateMedia(o: object): Promise<void> }).emulateMedia({ colorScheme });
				for (const [name, width, height] of [["laptop", 1120, 740], ["phone", 392, 720]] as const) {
					await t.p.setViewportSize({ width, height });
					await shot(t, `view-write-${colorScheme}-${name}`);
				}
			}
		}
		x.eq(await notice(t), "desktop-view: The browser could not save this view for your next visit.", "the failed view write");
	} },
	/** A desktop that does not come keeps nobody from the terminal. */
	"back-fails": { async run(x) {
		const { t } = await begin(x), S = "/usr/lib/podos/web-desktop";
		const breaks = (how: string) => t.must(`[ -e ${S}.good ] || cp -p ${S} ${S}.good; printf '#!/bin/sh\\n[ $1 != status ] || exit 3\\n${how}\\n' >${S}`);
		/** As after a visit in the desktop. */
		const again = async () => {
			await t.p.evaluate("bunix.session.set({ desktopView: true })");
			// The page did not see what the test has written to the disk.
			await until("Linux is saved", () => t.p.evaluate("bunix.session.sleep().then(() => true, (e) => { if (e.code !== 'save-cancelled') throw e; return false; })"));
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
		await until("the button works during a start", async () => await seen(t) === "terminal, Desktop");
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
