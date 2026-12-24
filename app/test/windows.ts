// SPDX-License-Identifier: 0BSD
// Programs of Linux with browser windows of their own, in the real page with
// the real Linux.
//
//   node app/test/windows.ts [CASE...]
//
// OUT is a site whose system has the desktop (desktop/README.md). SHOT: a
// directory for pictures. FILES: directories, with ":" between them, that go
// over the files of the image before the desktop starts: a change of the guest
// without a new image. SECOND: a second program, for example firefox-esr.

import { main } from "./case.ts";
import { sleep, Tab } from "./site.ts";
import { EDITOR, begin, calm, choose, chooser, edit, exitWithEdit, fullDisplays, handoffCase, names, noWindow, picture, ready, running, saves, says, seen, shared, shot, startMenu, until, windowChoice, windows, windowsShot, type Win } from "./window-kit.ts";

const cases: Parameters<typeof main>[0] = {
	/** A window of the desktop goes into a browser window: size, title, icon, typing, the clipboard, and its end from the side of Linux. */
	open: { async run(x) {
		const t = await begin(x), file = "/home/user/letter.txt";
		await t.must(`touch ${file}`, "user");
		await chooser(t);
		await t.p.keyboard.press("Escape");
		x.eq(await t.p.evaluate("document.getElementById('desktop').hidden"), true, "the user still sees the terminal");
		await edit(t, file);
		await chooser(t);
		x.note(`programs: ${(await names(t)).join(", ")}`);
		await shot(t.p, "chooser");
		const title = (await names(t)).find((n) => n.includes("letter.txt"))!;
		const w = await choose(t, title);
		x.eq(await shared(w), true, "the pictures come in shared memory");
		x.match(await w.evaluate("document.title"), /letter\.txt.*\(bunix\)/, "the title");
		x.match(await w.evaluate("document.querySelector('link[rel=icon]')?.href ?? ''"), /^data:image\/png/, "the icon");
		await w.mouse.click(200, 200);
		await w.keyboard.type("first line");
		await saves(t, w, x, file, "first line");
		await w.setViewportSize({ width: 820, height: 460 });
		await ready(w);
		await w.keyboard.press("Enter");
		await w.keyboard.type("second line");
		await saves(t, w, x, file, "first line\nsecond line");
		await shot(w, "open");
		// To the PC and back.
		await w.keyboard.press("Control+a");
		await w.keyboard.press("Control+c");
		await until("the text on the PC", () => w.evaluate("navigator.clipboard.readText().then((s) => s.replaceAll('\\r', '') === 'first line\\nsecond line')"), 10_000);
		await w.evaluate("navigator.clipboard.writeText('from the PC')");
		await w.keyboard.press("Control+v");
		await saves(t, w, x, file, "from the PC");
		// The program closes: its browser window goes too.
		await w.keyboard.press("Control+q");
		await noWindow(w);
		await until("no editor", async () => !(await running(t, EDITOR)), 10_000);
	} },
	/** Start a program in a browser window; close the window, and only this program ends. */
	start: { async run(x) {
		const t = await begin(x);
		await chooser(t);
		const t0 = Date.now(), a = await choose(t, "L3afpad");
		x.note(`click to the editor in its window: ${Date.now() - t0} ms`);
		await chooser(t);
		const b = await choose(t, "LXTerminal");
		await b.mouse.click(200, 200);
		// No key with Shift: type() sends none.
		await b.keyboard.type("touch said");
		await b.keyboard.press("Enter");
		await until("the terminal has the keys", async () => (await t.sh("test -f /home/user/said")).exitCode === 0, 20_000);
		await a.mouse.click(200, 200);
		await a.keyboard.type("words");
		await shot(a, "start-editor");
		await shot(b, "start-terminal");
		await a.keyboard.press("Control+a");
		await a.keyboard.press("Delete");
		await b.close();
		await until("the terminal has ended", async () => !(await running(t, "lxterminal")), 20_000);
		x.ok(await running(t, EDITOR), "the editor goes on");
		await a.keyboard.type("more");
		x.eq(await a.evaluate("program.view.ready"), true, "its window");
	} },
	/** Close the window of a program with text that is not saved: nothing is lost, and the page says where the question is. */
	asks: { async run(x) {
		const t = await begin(x);
		await chooser(t);
		const w = await choose(t, "L3afpad");
		await w.mouse.click(200, 200);
		await w.keyboard.type("not saved");
		await w.close();
		await until("the notice", () => t.p.evaluate("!document.getElementById('notice').hidden && /still open on the desktop/.test(document.getElementById('notice-text').textContent)"), 20_000);
		x.ok(await running(t, EDITOR), "the editor waits for the answer");
		const [again] = await Promise.all([t.p.waitForEvent("popup") as unknown as Promise<Win>, t.p.evaluate("[...document.querySelectorAll('#notice button')].find((b) => b.textContent === 'Show it').click()")]);
		await ready(again);
		await picture(t, again, "with the question");
		await shot(again, "asks");
	} },
	/** Load the window again: the same document, and nothing of it is lost. */
	reload: { async run(x) {
		const t = await begin(x), file = "/home/user/a.txt";
		await t.must(`touch ${file} /home/user/b.txt`, "user");
		await chooser(t);
		await t.p.keyboard.press("Escape");
		await edit(t, file);
		await edit(t, "/home/user/b.txt");
		await chooser(t);
		const w = await choose(t, (await names(t)).find((n) => n.includes("a.txt"))!);
		await w.mouse.click(200, 200);
		await w.keyboard.type("before ");
		const pid = await running(t, EDITOR);
		await w.reload();
		await ready(w);
		x.match(await w.evaluate("document.title"), /a\.txt/, "the title after the reload");
		await w.keyboard.type("after");
		await saves(t, w, x, file, "before after");
		await sleep(9000);
		x.eq(await running(t, EDITOR), pid, "the programs");
		x.eq(await w.evaluate("program.view.ready"), true, "the window");
	} },
	/** The machine sleeps behind an open window. The window stays, and a key wakes the machine. */
	sleep: { async run(x) {
		const t = await begin(x), file = "/home/user/letter.txt";
		await t.must(`touch ${file}`, "user");
		await chooser(t);
		await t.p.keyboard.press("Escape");
		await edit(t, file);
		await chooser(t);
		const w = await choose(t, (await names(t)).find((n) => n.includes("letter.txt"))!);
		await picture(t, w, "at first");
		await w.mouse.click(200, 200);
		await w.keyboard.type("before ");
		for (const how of ["park", "sleep"]) {
			await until(`the machine: ${how}`, () => t.p.evaluate(how === "park" ? "bunix.session.machine.park({noJobs:true}).then(() => true, () => false)" : "bunix.session.sleep().then(() => bunix.session.state === 'asleep')"), 60_000);
			await sleep(1000);
			x.eq(await says(w), "", `the window after ${how}`);
			await picture(t, w, `after ${how}`);
			await shot(w, `sleep-${how}`);
			const t0 = Date.now();
			await w.keyboard.type(`${how} `);
			await until("Linux runs", () => t.p.evaluate("bunix.session.state === 'running' && bunix.session.machine.state === 'running'"), 60_000);
			x.note(`${how}: awake ${Date.now() - t0} ms after the key`);
		}
		await saves(t, w, x, file, "before park sleep ");
	} },
	/** The page of the machine closes. The window with the program goes on with the machine. */
	host: { async run(x) {
		const t = await begin(x), file = "/home/user/letter.txt";
		await t.must(`touch ${file}`, "user");
		await chooser(t);
		await t.p.keyboard.press("Escape");
		await edit(t, file);
		await chooser(t);
		const w = await choose(t, (await names(t)).find((n) => n.includes("letter.txt"))!);
		await w.mouse.click(200, 200);
		await w.keyboard.type("before ");
		// It is in no file. A slow Linux needs a moment for the keys.
		await sleep(2000);
		await until("a save", () => t.p.evaluate("bunix.session.keep('keep').then(() => true)"), 60_000);
		const t0 = Date.now();
		await t.p.close({ runBeforeUnload: true });
		await until("the window has the machine", () => w.evaluate("!!document.getElementById('machine')"), 30_000);
		await ready(w, 120_000);
		x.note(`from the end of the page to the program: ${Date.now() - t0} ms`);
		await w.mouse.click(200, 200);
		await w.keyboard.press("End");
		await w.keyboard.type("after");
		await w.keyboard.press("Control+s");
		const inner = "document.getElementById('machine').contentWindow.bunix.session.machine.exec({ file: '/bin/cat', args: ['/home/user/letter.txt'], user: 'root' }).then((r) => r.stdout)";
		await until("the text in the file", () => w.evaluate(`${inner}.then((s) => s === "before after")`), 20_000).catch(async () => x.eq(await w.evaluate(inner), "before after", file));
		await shot(w, "host");
	} },
	/** A window with nothing in common with the page of the machine, as the Start menu opens it. */
	apart: { async run(x) {
		const t = await begin(x);
		await chooser(t);
		await t.p.keyboard.press("Escape");
		const id = await t.p.evaluate("bunix.record.id") as string, w = await t.p.context().newPage() as unknown as Win;
		await w.setViewportSize({ width: 900, height: 600 });
		await w.goto(`${x.s.url}w/${id}/l3afpad/`);
		await ready(w, 120_000);
		x.note(`shared memory: ${await shared(w)}`);
		await w.mouse.click(200, 200);
		await w.keyboard.type("apart");
		await w.evaluate("program.view.drawn = []");
		await w.keyboard.type(" and drawn");
		await until("drawings", () => w.evaluate("program.view.drawn.length > 3"), 10_000);
		await shot(w, "apart");
		x.match(await w.evaluate("location.href"), /#s=x[0-9a-f]+&i=[0-9a-f]{16}$/, "the address");
	} },
	/** A dialog that is larger than the window of its program gets a window of its own, soon after a key of the user. */
	dialog: { async run(x) {
		const t = await begin(x);
		await chooser(t);
		const w = await choose(t, "L3afpad");
		await w.mouse.click(200, 200);
		// A small one stays inside.
		await w.keyboard.press("Control+h");
		await sleep(3000);
		await shot(w, "dialog-inside");
		x.eq(t.p.context().pages().length, 2, "windows of the browser");
		await w.keyboard.press("Escape");
		await sleep(1000);
		x.note(`focus after the dialog: ${(await t.sh("DISPLAY=:0 timeout 3 icesh -f getWindowTitle", "user")).stdout.trim()}`);
		await w.setViewportSize({ width: 420, height: 300 });
		await ready(w);
		// The browser allows a window for some seconds after the key. The first dialog of a slow Linux can come later: then the window shows a button for it.
		const button = async () => {
			for (let i = 0; i < 300 && !w.isClosed(); i++, await sleep(100)) {
				if (await w.evaluate("(() => { const b = document.querySelector('.toast button'); b?.click(); return !!b; })()")) return x.note("the dialog came with a button");
				if (t.p.context().pages().length > 2) return;
			}
		};
		const [dialog] = await Promise.all([w.waitForEvent("popup") as unknown as Promise<Win>, w.keyboard.press("Control+o"), button()]).catch(async (e: Error) => {
			await shot(w, "dialog-failed");
			throw new Error(`${e.message}\n${(await t.sh("export DISPLAY=:0; xrandr | grep '+'; w-clients --popups | cut -c1-200; echo focus: $(timeout 3 icesh -f getWindowTitle)", "user")).stdout}`);
		});
		// A dialog keeps its least size: then the browser window draws it smaller.
		await ready(dialog, 60_000, false);
		await picture(t, dialog, "of the dialog");
		await shot(dialog, "dialog-outside");
		await shot(w, "dialog-parent");
		await dialog.keyboard.press("Escape");
		await noWindow(dialog);
		await ready(w);
		await w.mouse.click(200, 200);
		await w.keyboard.type("goes on");
		await picture(t, w, "after the dialog");
	} },
	/** One more window of the same program: it gets a window of its own too. */
	second: { async run(x) {
		const t = await begin(x);
		await chooser(t);
		const w = await choose(t, "L3afpad");
		await w.mouse.click(200, 200);
		const [other] = await Promise.all([w.waitForEvent("popup") as unknown as Promise<Win>, w.keyboard.press("Control+n")]);
		await ready(other);
		await picture(t, other, "of the second window");
		await other.close();
		await until("one editor", async () => (await windows(t)).length === 1, 20_000);
		x.eq(await w.evaluate("program.view.ready"), true, "the first window");
	} },
	/** A terminal counts its size in letters: its picture is not stretched, and nothing of the desktop shows beside it. */
	letters: { async run(x) {
		const t = await begin(x);
		await chooser(t);
		const [w] = await Promise.all([t.p.waitForEvent("popup") as unknown as Promise<Win>, t.p.evaluate("[...document.querySelectorAll('#d-windows button')].find((b) => b.textContent === 'LXTerminal').click()")]);
		await until("the terminal", () => w.evaluate("!!program?.view.ready"), 60_000);
		await sleep(2000);
		const size = await w.evaluate("(() => { const c = document.querySelector('.screen canvas'), r = c.getBoundingClientRect(); return { canvas: [c.width, c.height], shown: [r.width, r.height], window: [innerWidth, innerHeight] }; })()") as { canvas: number[]; shown: number[]; window: number[] };
		x.note(JSON.stringify(size));
		x.eq(size.shown, size.canvas, "one pixel is one pixel");
		x.ok(size.canvas.every((v, i) => v <= size.window[i]! && v > size.window[i]! - 40), "it nearly fills the window");
		await shot(w, "letters");
	} },
	/** The desktop ends while a program has a window: the window says so, and can start the program again. */
	ends: { async run(x) {
		const t = await begin(x);
		await chooser(t);
		const w = await choose(t, "L3afpad"), first = w.url();
		await t.must("XDG_RUNTIME_DIR=/run/user/1000 systemctl --user stop web-desktop.target", "user");
		await until("the window says it, or goes", async () => w.isClosed() || /has closed/.test(await says(w)), 30_000).catch(async (e: Error) => { throw new Error(`${e.message}: ${await t.p.evaluate("JSON.stringify([bunix.session.state, bunix.session.machine.state, !!bunix.desktop.running?.programs.view.screen, bunix.desktop.running?.list().length, document.getElementById('desktop').innerText.slice(-300)])")}, ${await says(w)}`); });
		x.note(w.isClosed() ? "the window has closed" : `the window says: ${await says(w)}`);
		x.ok(first, "an address");
	} },
	/** "Open in its own window" in the menu of the desktop. */
	menu: { async run(x) {
		const t = await begin(x);
		await chooser(t);
		await t.p.keyboard.press("Escape");
		await t.p.click("#m-desktop");
		await edit(t, "/home/user/letter.txt");
		await sleep(1500);
		const p = t.p as unknown as Win;
		await p.mouse.click(40, 645);
		await sleep(1500);
		await shot(p, "menu-start");
		// The browser opens a window only soon after a click of the user. The menu of the desktop has one.
		const [w] = await Promise.all([t.p.waitForEvent("popup") as unknown as Promise<Win>, p.keyboard.press("Escape").then(() => p.mouse.click(700, 300)).then(() => t.must("XDG_RUNTIME_DIR=/run/user/1000 DISPLAY=:0 /usr/lib/podos/web-desktop-agent window", "user"))]);
		await ready(w);
		x.match(await w.evaluate("document.title"), /letter\.txt/);
		x.match((await windows(t)).join("\n"), /^prog "\(?letter\.txt\)?" - \/usr\/lib\/podos\/web-desktop-agent window \d+$/, "the menu");
	} },
	/** Firefox and Writer beside each other: copy and paste in both directions, a dialog, and the end of one of them. */
	two: { async run(x) {
		const t = await begin(x), title = (w: Win) => w.evaluate("document.title") as Promise<string>;
		await t.must("printf '<title>empty</title><textarea autofocus oninput=\"document.title=value\" style=\"width:90%%;height:80%%\"></textarea>' >/home/user/form.html", "user");
		await chooser(t);
		const t0 = Date.now(), f = await choose(t, "Firefox ESR", 300_000);
		x.note(`click to Firefox in its window: ${Date.now() - t0} ms`);
		await chooser(t);
		const t1 = Date.now(), w = await choose(t, "LibreOffice Writer", 300_000);
		x.note(`click to Writer in its window: ${Date.now() - t1} ms`);
		await until("the document of Writer", async () => /Writer/.test(await title(w)), 90_000);
		await calm(t);
		// The greeting of the first start is a dialog of its own.
		const dialogs = () => t.p.evaluate("bunix.desktop.running.programs.windows.filter((w) => w.dialog).length") as Promise<number>;
		await until("the greeting", async () => await dialogs() > 0, 40_000).catch(() => x.note("no greeting"));
		await w.keyboard.press("Escape");
		await until("no dialog", async () => await dialogs() === 0, 20_000);
		await f.keyboard.press("Control+l");
		await f.keyboard.type("file:///home/user/form.html");
		await f.keyboard.press("Enter");
		await until("the form in Firefox", async () => /^empty/.test(await title(f)), 60_000);
		await calm(t);
		await w.mouse.click(480, 420);
		// Writer makes the first letter a large one.
		await w.keyboard.type("words of writer");
		await calm(t);
		await w.keyboard.press("Control+a");
		await w.keyboard.press("Control+c");
		await until("the text on the PC", () => w.evaluate("navigator.clipboard.readText().then((s) => /^words of writer\\s*$/i.test(s))"), 20_000);
		await f.mouse.click(300, 300);
		await f.keyboard.press("Control+v");
		await until("the text in Firefox", async () => /^words of writer/i.test(await title(f)), 30_000);
		await shot(f, "two-firefox");
		await f.keyboard.press("End");
		await f.keyboard.type(" and firefox");
		await f.keyboard.press("Control+a");
		await f.keyboard.press("Control+c");
		// A slow Firefox copies seconds after the key. Then the window asks, because a program could copy by itself too.
		const asked = async () => { for (let i = 0; i < 200; i++, await sleep(100)) if (await f.evaluate("(() => { const b = [...document.querySelectorAll('.toast button')].find((b) => /on this PC/.test(b.textContent)); b?.click(); return !!b; })()")) return x.note("the window asked for the copy"); };
		void asked().catch(() => {});
		await until("the text of Firefox on the PC", () => f.evaluate("navigator.clipboard.readText().then((s) => /^words of writer\\s+and firefox\\s*$/i.test(s))"), 20_000);
		await w.mouse.click(480, 420);
		await w.keyboard.press("Control+End");
		await w.keyboard.press("Control+v");
		await w.keyboard.press("Control+s");
		await until("the dialog to save", async () => await dialogs() > 0, 60_000);
		await sleep(1500);
		await shot(w, "two-save");
		await w.keyboard.press("Control+a");
		await w.keyboard.type("/home/user/both.odt");
		await w.keyboard.press("Enter");
		const read = "python3 -I -c \"import zipfile,re;print(re.sub('<[^>]+>','|',zipfile.ZipFile('/home/user/both.odt').read('content.xml').decode()))\"";
		await until("both texts in the document", async () => /words of writer.*words of writer.*and firefox/i.test((await t.sh(read)).stdout), 60_000);
		await shot(w, "two-writer");
		await f.close();
		await until("Firefox has ended", async () => !(await t.sh("pgrep -f firefox-esr/firefox")).stdout.trim() , 60_000);
		await w.keyboard.press("Control+End");
		await w.keyboard.type(" still here");
		await w.keyboard.press("Control+s");
		await until("the last words in the document", async () => /still here/.test((await t.sh(read)).stdout), 60_000);
	} },
	/** The Start menu: the page with the shortcut, the installation by the browser, a start from the shortcut with no other page of the site, and the end. */
	install: { async run(x) {
		// The Start menu cannot start a program in a browser without windows.
		if (process.platform === "win32") {
			await x.b.close();
			await x.browser({ headless: false });
		}
		const t = await begin(x), id = await t.p.evaluate("bunix.record.id") as string;
		await chooser(t);
		const [page] = await Promise.all([(t.p.context() as unknown as { waitForEvent(e: string): Promise<Win> }).waitForEvent("page"), t.p.evaluate("document.querySelector('#d-windows button[aria-label$=\": L3afpad\"]').click()")]);
		await until("the page of the shortcut", () => page.evaluate("document.querySelector('h1')?.textContent === 'L3afpad (bunix)' && document.querySelector('img').naturalWidth === 192"), 20_000);
		await shot(page, "install");
		const url = `${x.s.url}w/${id}/l3afpad/`, cdp = await t.p.context().newCDPSession(t.p);
		const icon = await page.evaluate(`fetch("${url}manifest.webmanifest").then((r) => r.json()).then((m) => [m.name, m.id, m.icons.length].join(" "))`);
		x.eq(icon, `L3afpad (bunix) /w/${id}/l3afpad/ 2`, "the manifest");
		await cdp.send("PWA.install", { manifestId: url, installUrlOrBundleUrl: `${url}#install` });
		await startMenu("L3afpad (bunix)");
		await page.close();
		await until("a save", () => t.p.evaluate("bunix.session.keep('keep').then(() => true)"), 60_000);
		// The way of the Start menu: it starts the program, and no page of the site has the machine.
		const other = await t.p.context().newPage() as unknown as Win, by = await t.p.context().newCDPSession(other);
		await other.goto(`${x.s.url}icon.svg`);
		await t.p.close();
		const lock = `navigator.locks.query().then((q) => q.held.some((l) => l.name === "bunix-machine-${id}"))`;
		await until("nobody has the machine", async () => !(await other.evaluate(lock)), 20_000);
		await other.goto("about:blank");
		const viewers = () => x.b.ctx.pages() as unknown as Win[];
		x.eq(viewers().filter((p) => p.url().startsWith(x.s.url)).length, 0, "all bunix pages closed before launch");
		if (process.platform === "win32") await startMenu("L3afpad (bunix)", true);
		else await by.send("PWA.launch", { manifestId: url });
		const w = await until("the installed program window", async () => viewers().find((p) => p.url().split("#")[0] === url), 90_000);
		await ready(w, 120_000, false);
		x.eq(await w.evaluate("matchMedia('(display-mode: standalone)').matches"), true, "standalone app window");
		x.eq(await w.evaluate(lock), true, "the installed window has the machine");
		await shot(w, "install-started");
		await windowsShot("install-windows");
		await other.goto(x.s.url);
		const now = new Tab(other, x.s);
		await now.waitRunning();
		await until("the editor started from the shortcut", () => running(now, EDITOR), 60_000);
		await until("one guest program window", async () => (await windows(now)).length === 1, 60_000);
		await ready(w, 60_000, false);
		await by.send("PWA.uninstall", { manifestId: url });
	} },
	/** From a key to the picture: on the desktop, in a window with shared memory, and in one that the browser keeps in another process. */
	delay: { async run(x) {
		const t = await begin(x), id = await t.p.evaluate("bunix.record.id") as string;
		await chooser(t);
		await t.p.keyboard.press("Escape");
		await t.p.click("#m-desktop");
		await edit(t, "/home/user/letter.txt");
		await calm(t);
		const measure = async (name: string, p: Win, view: string) => {
			await p.evaluate(`(window.way = [], window.wayKeys ??= (addEventListener("keydown", (e) => way.push(e.timeStamp), { capture: true }), 1), ${view}, 0)`);
			await p.keyboard.press("Control+a");
			await p.keyboard.press("Delete");
			await sleep(800);
			await p.evaluate("(window.way = [], window.drawings = [], 0)");
			for (let i = 0; i < 60; i++) {
				await p.keyboard.press("abcdefgh"[i % 8]!);
				await sleep(120);
			}
			const v = await p.evaluate("way.map((t) => drawings.find((d) => d > t) - t).filter(Number.isFinite).sort((a, b) => a - b)") as number[];
			x.ok(v.length > 40, `${name}: ${JSON.stringify(await p.evaluate("[way.length, drawings.length]"))} keys and drawings`);
			x.note(`${name}: median ${v[v.length >> 1]!.toFixed(1)} ms, p90 ${v[Math.floor(v.length * 0.9)]!.toFixed(1)} ms, ${v.length} keys`);
			return v[v.length >> 1]!;
		};
		const drawn = "(r, at) => { if (r.some((q) => q.width > 100 && q.height > 30)) (window.drawings ??= []).push(at); }";
		const desk = t.p as unknown as Win;
		await desk.mouse.click(300, 200);
		const a = await measure("desktop", desk, `bunix.desktop.running.programs.view.onDraw = ${drawn}`);
		const [w] = await Promise.all([t.p.waitForEvent("popup") as unknown as Promise<Win>, desk.mouse.click(300, 210).then(() => t.must("XDG_RUNTIME_DIR=/run/user/1000 DISPLAY=:0 /usr/lib/podos/web-desktop-agent window", "user"))]);
		await ready(w);
		// The size that it had on the desktop.
		await w.setViewportSize({ width: 600, height: 400 });
		await ready(w);
		const b = await measure("window", w, "(program.view.drawn = { push: (at) => (window.drawings ??= []).push(at) })");
		x.eq(await shared(w), true, "shared memory");
		const address = w.url(), apart = await t.p.context().newPage() as unknown as Win;
		await apart.setViewportSize({ width: 600, height: 400 });
		await apart.goto(address);
		await ready(apart);
		const c = await measure("window in another process", apart, "(program.view.drawn = { push: (at) => (window.drawings ??= []).push(at) })");
		x.eq([await shared(apart), id.length], [false, 32], "no shared memory");
		x.note(`against the desktop: window ${(100 * (b / a - 1)).toFixed(0)}%, in another process ${(100 * (c / a - 1)).toFixed(0)}%`);
	} },
	"slow-reload": { async run(x) {
		const owner = await begin(x);
		await chooser(owner);
		const viewer = await choose(owner, "L3afpad");
		const before = await running(owner, "l3afpad");
		x.ok(before, "the editor is running");
		// Delay the new document's greeting. The original document can depart normally.
		await viewer.addInitScript(`{
			const request = navigator.locks.request.bind(navigator.locks);
			navigator.locks.request = async (name, ...args) => {
				if (name.startsWith("bunix-window-lifetime ")) await new Promise((done) => setTimeout(done, 6000));
				return request(name, ...args);
			};
		}`);
		await viewer.reload().catch(() => {});
		await sleep(9000);
		const after = await running(owner, "l3afpad");
		x.eq(after, before, "the same editor still runs after a slow reload");
		await until("the restored editor", () => viewer.evaluate<boolean, void>("program.view.ready"));
	} },
	handoff: handoffCase("close"),
	reverse: handoffCase("close", true),
	"choice-on": { run: (x) => windowChoice(x, true) },
	"choice-off": { run: (x) => windowChoice(x, false) },
	full: { run: fullDisplays },
	"exit-window": { run: (x) => exitWithEdit(x, true) },
	"exit-desktop": { run: (x) => exitWithEdit(x, false) },
	/** Kill the browser with a program in a window. The next visit has it on the desktop, with its text. */
	kill: { async run(x) {
		let t = await begin(x);
		const file = "/home/user/letter.txt";
		await t.must(`touch ${file}`, "user");
		await chooser(t);
		await t.p.keyboard.press("Escape");
		await edit(t, file);
		await chooser(t);
		const w = await choose(t, (await names(t)).find((n) => n.includes("letter.txt"))!);
		await w.mouse.click(200, 200);
		await w.keyboard.type("before ");
		// It is in no file. A slow Linux needs a moment for the keys.
		await sleep(2000);
		await until("a save", () => t.p.evaluate("bunix.session.keep('keep').then(() => true)"), 60_000);
		x.b.kill("browser");
		await x.browser();
		// Edge opens the pages of a killed browser again by itself, and then the program is in its window with no hand.
		const pages = () => x.b.ctx.pages() as unknown as Win[], has = async (p: Win, js: string) => !!await p.evaluate(js).catch(() => false);
		await sleep(5000);
		let again = pages().find((p) => p.url().includes("/w/"));
		if (again) {
			await ready(again, 60_000, false);
			const host = await until("the page with the machine", async () => { for (const p of pages()) if (await has(p, "bunix.session?.state === 'running'")) return p; return null; });
			x.note("the browser opened the window of the program again");
			t = new Tab(host as never, x.s);
		} else {
			t = await x.tab();
			x.eq((await t.waitRunning()).how, "resumed", "the machine");
			await chooser(t);
			again = await choose(t, (await names(t)).find((n) => n.includes("letter.txt"))!);
		}
		await again.mouse.click(200, 200);
		await again.keyboard.press("End");
		await again.keyboard.type("after");
		await saves(t, again, x, file, "before after");
	} },
};
await main(Object.fromEntries(Object.entries(cases).map(([n, c]) => [n, { ...c, run: seen(c.run) }])));
