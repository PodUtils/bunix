// SPDX-License-Identifier: 0BSD
// What a user does with programs in browser windows of their own, for the
// tests in windows.ts.

import { execFileSync } from "node:child_process";
import type { Bench, Case } from "./case.ts";
import type { Page } from "./chrome.ts";
import { open as openSetup, page as setupPage, press as finishSetup } from "./setup-steps.ts";
import { PROMPT, sleep, type Tab } from "./site.ts";

export type Mouse = { click(x: number, y: number, o?: object): Promise<void>; move(x: number, y: number): Promise<void>; wheel(x: number, y: number): Promise<void> };
export type Win = Page & { mouse: Mouse; url(): string; isClosed(): boolean };

export const until = async <T>(what: string, fn: () => Promise<T>, ms = 60_000): Promise<NonNullable<T>> => {
	for (const end = Date.now() + ms; ;) {
		const v = await fn().catch(() => false as never);
		if (v) return v;
		if (Date.now() > end) throw new Error(`waited ${ms} ms for: ${what}`);
		await sleep(100);
	}
};
export const shot = async (p: Page, name: string) => void (process.env.SHOT && await p.screenshot({ path: `${process.env.SHOT}/app-${name}.png` }).catch(() => {}));
export const RUN = "/usr/lib/podos/web-desktop run --", EDITOR = "l3afpad";

/** Put FILES over the image, as in desktop/test/desk.ts. */
export async function overlay(t: Tab): Promise<void> {
	for (const dir of process.env.FILES?.split(":").filter(Boolean) ?? []) {
		const tar = execFileSync("tar", ["czf", "-", "--owner=0", "--group=0", "-C", dir, "."], { maxBuffer: 1 << 28 }).toString("base64");
		for (let at = 0; at < tar.length; at += 60_000) await t.must(`echo ${tar.slice(at, at + 60_000)} | base64 -d >>/var/tmp/files.tgz`);
		await t.must("tar xzf /var/tmp/files.tgz --keep-directory-symlink -C / && rm /var/tmp/files.tgz && systemctl daemon-reload && udevadm control --reload && udevadm trigger -c change -s input -s misc && udevadm settle");
		await t.must("XDG_RUNTIME_DIR=/run/user/1000 systemctl --user daemon-reload", "user");
	}
}

export async function begin(x: Bench): Promise<Tab> {
	const t = await x.first();
	await t.waitRunning();
	await t.waitText(PROMPT);
	await t.p.context().grantPermissions(["clipboard-read", "clipboard-write"]);
	await overlay(t);
	return t;
}

/** "More", then "Open a program in its own window". It starts the desktop if it must. */
export async function chooser(t: Tab): Promise<void> {
	await t.p.click("#m-more");
	await t.p.click("#m-windows");
	await until("the list of programs", () => t.p.evaluate("[...document.querySelectorAll('#d-windows button')].length > 4"), 180_000);
}

export const names = (t: Tab) => t.p.evaluate("[...document.querySelectorAll('#d-windows button:not([aria-label])')].map((b) => b.textContent)") as Promise<string[]>;

/** A click on this name in the chooser opens a browser window, and the program is in it. */
export async function choose(t: Tab, name: string, ms = 120_000): Promise<Win> {
	const [w] = await Promise.all([t.p.waitForEvent("popup") as unknown as Promise<Win>, t.p.evaluate(`[...document.querySelectorAll('#d-windows button')].find((b) => b.textContent === ${JSON.stringify(name)}).click()`)]);
	await ready(w, ms);
	return w;
}

/** The program is in its window, and its picture has the size of the window. */
export async function ready(w: Win, ms = 60_000, whole = true): Promise<void> {
	await until("the program in its window", () => w.evaluate("!!program?.view.ready && !document.querySelector('.screen').classList.contains('old')"), ms).catch(async (e: Error) => {
		throw new Error(`${e.message}. It says: ${await w.evaluate("document.body.innerText").catch(String)}, at ${w.url()}`);
	});
	if (whole) await until("the picture fills the window", () => w.evaluate(`(() => {
		const c = document.querySelector('.screen canvas');
		const dw = innerWidth * devicePixelRatio - c.width, dh = innerHeight * devicePixelRatio - c.height;
		if (Math.abs(dw) < 2 && Math.abs(dh) < 2) return true;
		if (!location.pathname.endsWith('/lxterminal/')) return false;
		const box = c.getBoundingClientRect();
		return dw >= 0 && dw < 40 && dh >= 0 && dh < 40 &&
			Math.abs(box.width * devicePixelRatio - c.width) < 2 && Math.abs(box.height * devicePixelRatio - c.height) < 2;
	})()`), 15_000).catch(async (e: Error) => {
		throw new Error(`${e.message}: ${await w.evaluate("(() => { const c = document.querySelector('.screen canvas'); return [c.width, c.height, innerWidth, innerHeight].join(' '); })()")}`);
	});
}
/** The window shows the program, and not only the desktop behind it. A program window begins at the first pixel, and the desktop has one colour there. */
export async function picture(t: Tab, w: Win, what: string): Promise<void> {
	await until(`a picture ${what}`, () => w.evaluate(`(() => {
		const c = document.querySelector(".screen canvas"), ctx = new OffscreenCanvas(c.width, 60).getContext("2d");
		ctx.drawImage(c, 0, 0);
		return new Set(new Uint32Array(ctx.getImageData(0, 0, c.width, 60).data.buffer)).size > 4;
	})()`), 8000).catch(async (e: Error) => {
		throw new Error(`${e.message}\n${(await t.sh("export DISPLAY=:0; xrandr | grep '+'; w-clients --popups | cut -c1-300; journalctl -b --no-pager -o cat -n 12", "user")).stdout}`);
	});
}
export const says = (w: Win) => w.evaluate("document.querySelector('.card').hidden ? '' : document.querySelector('.card').innerText") as Promise<string>;
export const shared = (w: Win) => w.evaluate("program.view.shared");
export const windows = async (t: Tab) => (await t.sh(`DISPLAY=:0 /usr/lib/podos/web-desktop-agent windows`, "user")).stdout.trim().split("\n").filter(Boolean);
export const running = async (t: Tab, name: string) => (await t.sh(`pgrep -x ${name}`)).stdout.trim();

/** Linux has little to do for some seconds: a large program has ended its start. On a busy test machine that can take for ever, so not longer than this. */
export const calm = (t: Tab, ms = 90_000) => until("a quiet Linux", async () => (await t.sh("a=$(awk 'NR==1{print $5, $2+$3+$4+$5}' /proc/stat); sleep 3; b=$(awk 'NR==1{print $5, $2+$3+$4+$5}' /proc/stat); echo $a $b | awk '{exit !(($3-$1) > 0.7*($4-$2))}'")).exitCode === 0, ms).catch(() => {});

/** Open this file in the editor on the desktop. */
export async function edit(t: Tab, file: string): Promise<void> {
	await t.must(`${RUN} ${EDITOR} ${file}`);
	await until(`the editor with ${file}`, async () => (await windows(t)).some((l) => l.includes(file.split("/").at(-1)!)), 60_000);
}

export async function saves(t: Tab, w: Win, x: Bench, file: string, want: string): Promise<void> {
	await w.keyboard.press("Control+s");
	let got = "";
	await until("the text in the file", async () => (got = (await t.sh(`cat ${file}`)).stdout) === want, 20_000).catch(() => {});
	x.eq(got, want, file);
}

/** Use the installed entry from the Windows Start menu. */
export async function startMenu(name: string, start = false): Promise<void> {
	if (process.platform !== "win32") return;
	const script = `$ErrorActionPreference = 'Stop'
$a = @(Get-StartApps | Where-Object { $_.Name -eq $env:BUNIX_TEST_APP_NAME })
if ($a.Count -eq 0) { 'pending'; exit 0 }
if ($a.Count -ne 1) { throw 'More than one Start menu entry has this name.' }
${start ? 'Start-Process ("shell:AppsFolder\\" + $a[0].AppID)' : ''}
'found'`;
	for (let i = 0; i < 11; i++) {
		const said = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
			encoding: "utf8", timeout: 15_000, env: { ...process.env, BUNIX_TEST_APP_NAME: name },
		}).trim();
		if (said === "found") return;
		await sleep(2000);
	}
	throw new Error("Windows did not list the installed program in the Start menu.");
}

export const noWindow = (w: Win) => until("the window closes itself", async () => w.isClosed(), 15_000);

/** On a fault, a picture of each window. */
export const seen = (run: (x: Bench) => Promise<void>) => async (x: Bench): Promise<void> => {
	try {
		await run(x);
	} catch (e) {
		for (const [i, p] of x.b.ctx.pages().entries()) await shot(p, `${x.name}-fault-${i}`);
		throw e;
	}
};

/** The whole screen of Windows, with the taskbar. */
export async function windowsShot(name: string): Promise<void> {
	if (process.platform !== "win32" || !process.env.SHOT) return;
	const script = `Add-Type -AssemblyName System.Windows.Forms, System.Drawing; $b = [System.Windows.Forms.SystemInformation]::VirtualScreen; $i = New-Object System.Drawing.Bitmap $b.Width, $b.Height; [System.Drawing.Graphics]::FromImage($i).CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size); $i.Save($env:SHOT_FILE)`;
	try {
		execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { env: { ...process.env, SHOT_FILE: `${process.env.SHOT}/app-${name}.png` } });
	} catch {
		// A session without a screen.
	}
}

/** A normal browser exit must keep both the saved file and the newer editor buffer. */
export async function exitWithEdit(x: Bench, popup: boolean): Promise<void> {
	let t = await begin(x);
	const file = "/home/user/exit-edit.txt", saved = "saved before exit", added = " and still editing";
	await t.must(`touch ${file}`, "user");
	await t.p.click("#m-desktop");
	await until("the desktop", () => t.p.evaluate("!!bunix.desktop.running?.programs.ready"), 180_000);
	await edit(t, file);
	let editor = t.p as Win;
	if (popup) {
		await chooser(t);
		editor = await choose(t, (await names(t)).find((n) => n.includes("exit-edit.txt"))!);
	}
	await editor.keyboard.type(saved);
	await saves(t, editor, x, file, saved);
	await editor.keyboard.type(added);
	await editor.keyboard.press("Control+a");
	await editor.keyboard.press("Control+c");
	await until("the guest copied the last edit", async () => await editor.evaluate("navigator.clipboard.readText()") === saved + added);
	const pid = await running(t, EDITOR);
	x.ok(pid, "the editor runs before exit");
	await x.b.ctx.close();
	await x.b.gone();
	x.eq(x.b.processes().length, 0, "the browser exited normally");
	await x.browser();
	t = await x.tab();
	x.eq((await t.waitRunning()).how, "resumed", "the same guest resumed");
	x.eq(await t.must(`cat ${file}`), saved, "the saved file");
	x.eq(await running(t, EDITOR), pid, "the same editor");
	if (popup) {
		await chooser(t);
		const title = (await names(t)).find((n) => n.includes("exit-edit.txt"));
		x.ok(title, "the editor still has the document");
		editor = await choose(t, title!);
	} else {
		await t.p.click("#m-desktop");
		await until("the desktop after restart", () => t.p.evaluate("!!bunix.desktop.running?.programs.ready"), 180_000);
		editor = t.p as Win;
	}
	await saves(t, editor, x, file, saved + added);
}

/** Fill all available displays. The next program must stay on display zero and keep its identity on retry. */
export async function fullDisplays(x: Bench): Promise<void> {
	const t = await begin(x);
	await chooser(t);
	const free = await t.p.evaluate<number, never>("bunix.desktop.running.programs.free");
	x.ok(free >= 6 && free <= 15, "the expected range of extra displays");
	const opened: Win[] = [];
	for (let n = 0; n < free; n++) {
		if (n) await chooser(t);
		opened.push(await choose(t, "L3afpad"));
	}
	await chooser(t);
	const [extra] = await Promise.all([
		t.p.waitForEvent("popup") as unknown as Promise<Win>,
		t.p.evaluate("[...document.querySelectorAll('#d-windows button')].find((b) => b.textContent === 'L3afpad').click()"),
	]);
	await until("the program stays on the desktop", async () => (await says(extra)).includes("on your Linux desktop"));
	x.eq(await t.p.evaluate("document.getElementById('desktop').hidden"), false, "the desktop is visible");
	const hash = new URL(extra.url()).hash, mark = new URLSearchParams(hash.slice(1)).get("i");
	x.ok(mark, "the extra viewer names the existing guest window");
	const display = () => t.p.evaluate(`bunix.desktop.running.programs.windows.find((w) => w.mark === ${JSON.stringify(mark)})?.display`);
	x.eq(await display(), 0, "the extra editor is on display zero");
	const count = await windows(t);
	await opened[0]!.keyboard.press("Control+Alt+End");
	await opened[0]!.click("button:text-is('Move it to the desktop')");
	await until("one display is free", () => t.p.evaluate("bunix.desktop.running.programs.free === 1"));
	await extra.click("button:text-is('Try again')");
	await ready(extra);
	x.eq(new URL(extra.url()).hash, hash, "retry kept the editor");
	x.ok(Number(await display()) > 0, "the same editor has its own display");
	x.eq((await windows(t)).length, count.length, "retry did not launch a second editor");
}

export function handoffCase(change: "close" | "reload" | "crash" | "freeze", reverse = false, giveBack = false): Case {
	return { async run(x) {
		const owner = await begin(x);
		await chooser(owner);
		await owner.p.keyboard.press("Escape");
		const viewers: Win[] = [];
		for (const name of reverse ? ["second", "first"] : ["first", "second"]) {
			const path = "/home/user/" + name + ".txt";
			await owner.must("touch " + path, "user");
			await edit(owner, path);
			await chooser(owner);
			const title = (await names(owner)).find((entry) => entry.includes(name + ".txt"));
			x.ok(title, "the named document exists");
			viewers.push(await choose(owner, title!));
		}
		const [first, second] = reverse ? viewers.reverse() : viewers;
		await first!.bringToFront();
		await first!.mouse.click(200, 200);
		await first!.keyboard.type("before");
		await until("modified editor title", () => first!.evaluate<boolean, void>("document.title.includes('*')"));
		await until("owner checkpoint", () => owner.p.evaluate<boolean, void>("bunix.session.keep('keep').then(() => true)"));
		const monitor = await x.b.ctx.newPage();
		await monitor.goto(x.s.url + "site.json");
		await first!.bringToFront();
		await monitor.evaluate(`{
			window.samples = [];
			const start = performance.now();
			window.sampler = setInterval(async () => {
				const locks = (await navigator.locks.query()).held.filter(l => l.name?.startsWith('bunix-machine-'));
				const owners = locks.map(l => l.clientId).sort().join(',');
				if (samples.at(-1)?.owners !== owners) samples.push({ms: Math.round(performance.now()-start), owners, count:locks.length});
			}, 25);
		}`);
		const session = await x.b.ctx.newCDPSession(owner.p);
		if (change === "freeze") {
			await session.send("Page.setWebLifecycleState", { state: "frozen" });
			if (!giveBack) await first!.keyboard.type("middle");
			await session.send("Page.setWebLifecycleState", { state: "active" });
		} else {
			if (change === "close") await owner.p.close({ runBeforeUnload: true });
			if (change === "reload") void owner.p.reload().catch(() => {});
			if (change === "crash") void session.send("Page.crash").catch(() => {});
			await until("first viewer reconnecting", () => first!.evaluate<boolean, void>("!program.view.ready"), 20_000);
			if (!giveBack) await first!.keyboard.type("middle");
		}
		const report = async () => {
			console.log("machine lock samples", await monitor.evaluate("samples.map(({ms,count}) => [ms,count])"));
			for (const page of viewers) console.log("viewer", await page.evaluate(`({
				ready: program.view.ready, hidden:document.hidden, message:document.querySelector('.card')?.innerText,
				owner: !!document.querySelector('iframe#machine')?.contentWindow.bunix?.claim?.held,
				state: document.querySelector('iframe#machine')?.contentWindow.bunix?.session?.state
			})`).catch(() => "unavailable"));
		};
		try {
			for (const page of [first!, second!]) {
				await page.bringToFront();
				await ready(page, 45_000);
			}
		} catch (err) {
			await report();
			console.log("automatic reconnect failed", (err as Error).message.split(". It says:")[0]);
			for (const page of [first!, second!]) {
				await page.bringToFront();
				await page.evaluate("[...document.querySelectorAll('.card button')].find(b => b.textContent === 'Try again')?.click()");
				await ready(page, 30_000);
			}
		}
		await report();
		await first!.bringToFront();
		await first!.mouse.click(180, 180);
		await first!.keyboard.press("Control+End");
		await first!.keyboard.type("after");
		await first!.keyboard.press("Control+s");
		const pages = [...viewers, ...(change === "reload" || change === "freeze" ? [owner.p] : [])];
		const holders = await Promise.all(pages.map((w) => w.evaluate<boolean, void>("!!(window.bunix ?? document.querySelector('iframe#machine')?.contentWindow.bunix)?.claim?.held").catch(() => false)));
		x.eq(holders.filter(Boolean).length, 1, "one owner after the handoff");
		const holder = pages[holders.indexOf(true)]!;
		const read = (name: string) => holder.evaluate<string, string>(async (file) => {
			type MachinePage = Window & { bunix?: { session: { machine: { exec(o: object): Promise<{ stdout: string }> } } } };
			const app = (window as MachinePage).bunix ?? (document.querySelector<HTMLIFrameElement>("iframe#machine")?.contentWindow as MachinePage)?.bunix;
			return (await app!.session.machine.exec({ file: "/bin/cat", args: ["/home/user/" + file + ".txt"], user: "root" })).stdout;
		}, name);
		await until("file contains final input", async () => (await read("first")).includes("after"));
		const expected = giveBack ? "beforeafter" : "beforemiddleafter";
		x.eq([await read("first"), await read("second")], [expected, ""], "keys before, during and after the handoff");
		if (giveBack) {
			const tab = await x.tab();
			await tab.waitRunning();
			x.eq(await tab.p.evaluate("bunix.claim.held"), true, "ordinary page retakes the machine");
			for (const viewer of viewers) {
				await viewer.bringToFront();
				await ready(viewer, 60_000);
				x.eq(await viewer.evaluate("!!document.querySelector('iframe#machine')?.contentWindow.bunix?.claim?.held"), false, "viewer releases ownership");
			}
			x.eq(await tab.must("cat /home/user/first.txt"), expected, "file after the usual page returns");
			console.log("ordinary page owns the machine again, both viewers ready, document intact");
		}
	} };
}

/** Install the same desktop in a fresh profile with the independent window choice on or off. */
export async function windowChoice(x: Bench, enabled: boolean): Promise<void> {
	const t = await openSetup(x);
	await t.p.click("#setup-own");
	for (const page of ["system", "use"]) if (await setupPage(t) === page) await t.p.click("#setup button.main");
	x.eq(await setupPage(t), "features", "setup offers feature choices");
	for (const [id, want] of [["desktop", true], ["program-windows", enabled]] as const) {
		const selector = "#feature-" + id;
		const checked = await t.p.evaluate<boolean | null, string>((s) => document.querySelector<HTMLInputElement>(s)?.checked ?? null, selector);
		x.ok(checked !== null, "setup offers " + id);
		if (checked !== want) await t.p.click(selector);
	}
	await finishSetup(x, t, ["features", "pc", "summary"]);
	await t.p.click("#setup button.main");
	await t.waitRunning();
	x.eq(await t.p.evaluate("bunix.record.features.includes('program-windows')"), enabled, "the saved choice");
	await t.p.click("#m-more");
	x.eq(await t.p.evaluate("document.getElementById('m-windows').checkVisibility()"), enabled, "the menu follows the choice");
	await t.p.keyboard.press("Escape");
	await t.p.click("#m-desktop");
	await until("the ordinary desktop shows a picture", () => t.p.evaluate("document.querySelector('#desktop canvas')?.style.visibility === 'visible'"), 180_000);
	x.eq(await t.p.evaluate("[!!bunix.windows, !!bunix.desktop.running]"), [enabled, enabled], "the owner and window watcher");
	if (enabled) {
		await chooser(t);
		const w = await choose(t, "L3afpad");
		await picture(t, w, "with the choice enabled");
	} else {
		x.eq(x.s.asked.filter((p) => /\/(viewer|pane)\.js$/.test(p)), [], "no viewer or pane request");
		x.eq(x.b.ctx.pages().filter((p) => (p as Win).url().includes("/w/")).length, 0, "no program window");
	}
	const viewerBytes = [...x.s.sent].filter(([p]) => /\/(viewer|pane)\.js$/.test(p)).reduce((n, [, bytes]) => n + bytes, 0);
	x.note(`viewer responses ${viewerBytes} bytes; origin storage ${await t.p.evaluate("navigator.storage.estimate().then((s) => s.usage)")} bytes`);
}

/** A slow copy asks for the user's consent in the window that sent it. */
export async function copiedText(w: Win, want: RegExp): Promise<void> {
	await until("the copied text " + want, async () => {
		if (await w.evaluate("[...document.querySelectorAll('.toast button')].some(b => b.textContent === 'Use it on this PC too')")) {
			await w.click(".toast button:text-is('Use it on this PC too')");
		}
		return want.test(await w.evaluate<string, void>("navigator.clipboard.readText()"));
	}, 60_000);
}

/** Return the viewer that contains the named guest dialog. */
async function guestDialog(t: Tab, parent: Win, name: RegExp): Promise<Win> {
	const parentMark = new URLSearchParams(new URL(parent.url()).hash.slice(1)).get("i");
	return until("the dialog " + name, async () => {
		const list = await t.p.evaluate<{ id: number; parent: number; mark: string; dialog: boolean; title: string; display: number }[], void>(
			"bunix.desktop.running.programs.windows.map(({id,parent,mark,dialog,title,display}) => ({id,parent,mark,dialog,title,display}))");
		const owner = list.find(w => w.mark === parentMark);
		const child = owner && list.find(w => w.parent === owner.id && name.test(w.title));
		if (!child) return null;
		const viewer = t.p.context().pages().find(page => new URLSearchParams(new URL((page as Win).url()).hash.slice(1)).get("i") === child.mark) as Win | undefined;
		if (viewer) {
			await ready(viewer, 20_000, false);
			return viewer;
		}
		const offer = '.toast [data-id="dialog-' + child.mark + '"] button';
		if (await parent.evaluate<boolean, string>(selector => !!document.querySelector(selector), offer)) {
			await parent.click(offer);
			return null;
		}
		return child.display === 0 || child.display === owner.display ? parent : null;
	});
}

/** Fill the Save dialog in its own viewer or in the program's display. */
export async function saveDocument(t: Tab, w: Win, file: string): Promise<void> {
	const save = await guestDialog(t, w, /save|file name/i);
	await save.bringToFront();
	await calm(t, 30_000);
	await save.keyboard.press("Control+a");
	await save.evaluate(path => navigator.clipboard.writeText(path), file);
	await save.keyboard.press("Control+v");
	await calm(t, 15_000);
	await save.keyboard.press("Enter");
}

/** Paste a local URL in Firefox and wait for the guest page title. */
export async function firefoxFile(t: Tab, f: Win, path: string, title: string): Promise<void> {
	await f.bringToFront();
	await calm(t);
	await f.mouse.click(480, 64);
	await f.keyboard.press("Control+l");
	await f.evaluate((url) => navigator.clipboard.writeText(url), "file://" + path);
	await f.keyboard.press("Control+v");
	await calm(t, 15_000);
	await f.keyboard.press("Enter");
	await until("Firefox shows " + title, async () => (await f.evaluate<string, void>("document.title")).includes(title), 180_000);
}

/** Download in Firefox, edit the download in Writer, and print the saved file in Firefox. */
export async function fileBetweenPrograms(x: Bench): Promise<void> {
	const t = await begin(x), dir = "/home/user", name = "window-letter.txt";
	const file = dir + "/Downloads/" + name, pdf = dir + "/window-proof.pdf";
	const initial = "from firefox", prefix = "edited in writer: ", expected = prefix + initial;
	const page = '<title>Window download</title><style>body{margin:0;display:flex}a{width:50vw;height:100vh}</style>' +
		'<a download="' + name + '" href="data:text/plain,from%20firefox">Download the letter</a>' +
		'<a href="Downloads/' + name + '">Read the saved letter</a>';
	await t.must(`test ! -e ${file} && test ! -e ${pdf} && cat >${dir}/download.html <<'HTML'\n${page}\nHTML`, "user");
	await chooser(t);
	const f = await choose(t, "Firefox ESR", 300_000);
	await firefoxFile(t, f, dir + "/download.html", "Window download");
	await f.mouse.click(300, 300);
	await until("the Firefox download", async () => {
		const result = await t.sh("cat " + file);
		return result.exitCode === 0 && result.stdout === initial;
	});

	x.note("Firefox downloaded the expected text");
	await t.must(`${RUN} libreoffice --writer --norestore ${file}`);
	await until("Writer opens the download", async () => (await windows(t)).some(s => s.includes(name)), 300_000);
	await chooser(t);
	const w = await choose(t, (await names(t)).find(s => s.includes(name))!);
	await w.setViewportSize({ width: 1200, height: 840 });
	await ready(w);
	await calm(t);
	await w.keyboard.press("Escape");
	await w.mouse.click(500, 400);
	await w.keyboard.press("Control+a");
	await w.keyboard.press("Control+c");
	await copiedText(w, /^from firefox\s*$/);
	await w.keyboard.press("Control+Home");
	await w.evaluate((text) => navigator.clipboard.writeText(text), prefix);
	await w.keyboard.press("Control+v");
	await w.keyboard.press("Control+a");
	await w.keyboard.press("Control+c");
	await copiedText(w, /^edited in writer: from firefox\s*$/);
	const mark = new URLSearchParams(new URL(w.url()).hash.slice(1)).get("i");
	const ownerId = await t.p.evaluate<number, void>(`bunix.desktop.running.programs.windows.find(w => w.mark === ${JSON.stringify(mark)}).id`);
	const children = () => t.p.evaluate<number[], void>(
		`bunix.desktop.running.programs.windows.filter(w => w.parent === ${ownerId}).map(w => w.id)`);
	const previous = await children();
	await w.keyboard.press("Control+s");
	const saved = async () => (await t.sh("cat " + file)).stdout.trimEnd() === expected;
	const warning = await until("Writer saved or asked to keep the text format", async () =>
		await saved() ? "saved" : (await children()).find(id => !previous.includes(id)));
	if (warning !== "saved") {
		// The Text Format button is at the lower right of the dialog. X gives both positions on the same root screen.
		const box = async (id: number) => {
			const geometry = await t.must("DISPLAY=:0 icesh -w " + id + " getGeometry", "user");
			const match = /(\d+)x(\d+)([+-]\d+)([+-]\d+)/.exec(geometry);
			if (!match) throw new Error("Unknown window geometry: " + geometry);
			return { width: Number(match[1]), height: Number(match[2]), x: Number(match[3]), y: Number(match[4]) };
		};
		const parent = await box(ownerId), child = await box(warning);
		await shot(w, "two-file-format");
		await w.mouse.click(child.x - parent.x + child.width - 85, child.y - parent.y + child.height - 30);
	}
	await until("Writer saved the changed download", saved);
	x.note("Writer saved the expected edit in the downloaded file");

	await f.setViewportSize({ width: 1200, height: 840 });
	await ready(f);
	await f.bringToFront();
	await f.mouse.click(900, 300);
	await calm(t);
	// Writer last copied the same text. Require a new copy from Firefox.
	await f.evaluate(() => navigator.clipboard.writeText(""));
	await f.mouse.click(300, 300);
	await f.keyboard.press("Control+a");
	await f.keyboard.press("Control+c");
	await copiedText(f, /^edited in writer: from firefox\s*$/);
	await f.keyboard.press("Control+p");
	await calm(t);
	await shot(f, "two-file-print");
	await f.keyboard.press("Enter");
	await saveDocument(t, f, pdf);
	await until("the complete PDF", async () => (await t.sh(`test "$(head -c 5 ${pdf})" = '%PDF-' && tail -c 1024 ${pdf} | grep -aq '%%EOF'`)).exitCode === 0);
	const printed = await t.must("pdftotext " + pdf + " -");
	x.ok(printed.includes(expected), "the PDF contains the edit from Writer");
	x.eq(await w.evaluate("program.view.ready"), true, "Writer still has its own window");
}
