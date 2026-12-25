// SPDX-License-Identifier: 0BSD
// Run full-screen cases with node app/test/immersive.ts [CASE...].
// The Windows layout matrix sends native scan codes. Other platforms use browser test input.

import { spawn } from "node:child_process";
import { main, type Bench } from "./case.ts";
import { enterGtkUnicode, pressLayout, runWindowsLayoutRows } from "./keys-windows.ts";
import { RealKeys } from "./real-keys.ts";
import { PROMPT, sleep, type Tab } from "./site.ts";
const windows = process.platform === "win32";
const FULL = "document.fullscreenElement === document.documentElement", BAR = "document.getElementById('bar').checkVisibility()";
const until = async (what: string, fn: () => Promise<unknown>, ms = 20_000): Promise<void> => {
	for (const end = Date.now() + ms; !(await fn().catch(() => false)); await sleep(100)) if (Date.now() > end) throw new Error(`waited ${ms} ms for: ${what}`);
};
/** What the terminal of the page sends for a key, as od shows it. For Alt+Tab it is the same as for Tab. */
const SENDS: Record<string, string> = { Esc: "033", "Ctrl+W": "027", "Ctrl+T": "024", "Ctrl+N": "016", "Ctrl+R": "022", "Ctrl+J": "\\n", F1: "033 O P", F5: "033 [ 1 5 ~", F11: "033 [ 2 3 ~", F12: "033 [ 2 4 ~", Tab: "\\t", "Alt+Tab": "\\t" };
const NAMES: Record<string, string> = { Esc: "Escape", Ctrl: "Control", Win: "Meta" };

interface Mode { t: Tab; other(title: string): Promise<string>; press(k: string, holdMs?: number): Promise<string>; end(): Promise<void> }
async function open(x: Bench, may: Record<string, "granted" | "denied" | "prompt"> = {}, args: string[] = []): Promise<Mode> {
	const keys = windows ? new RealKeys() : null;
	await x.b.close();
	await x.browser({ headless: !windows, args });
	const t = await x.first();
	await t.waitRunning();
	await t.waitText(PROMPT);
	for (const [name, setting] of Object.entries(may)) await (await x.b.ctx.newCDPSession(t.p)).send("Browser.setPermission", { origin: new URL(x.s.url).origin, permission: { name }, setting });
	const title = (await t.p.evaluate("document.title") as string).split(" ")[0]!;
	return {
		t,
		other: async (name) => await keys?.front(name) ?? "",
		press: async (k, holdMs = 60) => {
			if (!keys) return t.p.keyboard.press(k.split("+").map((c) => NAMES[c] ?? (/^[A-Z]$/.test(c) ? `Key${c}` : c)).join("+")).then(() => "");
			const front = await keys.front(title);
			x.ok(front.startsWith(title), `the browser is not in front, but: ${front}`);
			return keys.press(k, holdMs);
		},
		end: async () => keys?.close(),
	};
}

/** What Linux reads while `fn` presses keys. */
async function read({ t }: Mode, fn: () => Promise<void>): Promise<string> {
	await t.must("rm -f /tmp/keys /tmp/reads");
	await t.type("stty raw -echo; sh -c 'echo $$ >/tmp/reads; exec cat' >/tmp/keys; stty sane");
	await until("the terminal reads", async () => (await t.sh("test -s /tmp/reads")).exitCode === 0);
	try {
		await fn();
		await sleep(500);
	} finally {
		await t.must('kill "$(cat /tmp/reads)"');
	}
	return (await t.must("od -An -c /tmp/keys | tr -s ' \\n' ' '")).trim();
}

/** Start the desktop and wait for its first visible frame. */
async function desktop(t: Tab, x: Bench): Promise<void> {
	x.eq(await t.p.evaluate("document.getElementById('m-desktop').hidden"), false, "The test site needs a desktop");
	await t.p.click("#m-desktop");
	await until("the desktop", () => t.p.evaluate("document.querySelector('#desktop canvas')?.style.visibility === 'visible' && [...document.querySelectorAll('#desktop .dw-cover')].every((c) => !c.checkVisibility())"), 180_000);
}

/** What the devices of Linux say while `fn` works: "type:code:value" of each event, from the kernel. */
async function events({ t }: Mode, name: string, fn: () => Promise<void>): Promise<string[]> {
	const file = await t.must(`grep -A5 'Name="[^"]*${name}' /proc/bus/input/devices | grep -om1 'event[0-9]*'`);
	await t.must(`rm -f /tmp/events; (cat /dev/input/${file} >/tmp/events 2>/dev/null & echo $! >/tmp/events.pid); sleep .3`);
	try {
		await fn();
		await sleep(700);
	} finally {
		await t.sh("kill $(cat /tmp/events.pid)");
	}
	return (await t.must("od -An -v -tu2 -w24 /tmp/events | awk '$9 { print $9 \":\" $10 \":\" ($11 + 65536 * $12) }'")).split("\n").filter(Boolean);
}
/** Linux key codes. */
const CODES: Record<string, number> = { Esc: 1, Tab: 15, Ctrl: 29, Alt: 56, Win: 125, F1: 59, F5: 63, F11: 87, F12: 88, W: 17, T: 20, N: 49, R: 19, F4: 62, D: 32 };

/** Full screen with the button, as a person does it. */
async function enter(m: Mode, x: Bench): Promise<void> {
	x.eq(await m.t.p.evaluate(BAR), true, "the bar before");
	await m.t.p.click("#m-full");
	await until("full screen", () => m.t.p.evaluate(FULL));
}

/** Read terminal bytes or the file saved by a desktop editor after Windows sends scan codes. */
async function layouts(x: Bench, surface: "terminal" | "desktop", trial: "native" | "paste" | "unicode" | "menu" = "native"): Promise<void> {
	await x.b.close();
	await x.browser({ headless: !windows, csp: true });
	const t = await x.first(), { p } = t;
	await t.waitRunning();
	await t.waitText(PROMPT);
	if (trial === "native") x.ok(await p.evaluate("navigator.userAgent.includes('Edg/')"), "The layout matrix needs Microsoft Edge");
	const file = "/tmp/layout-matrix.txt";
	if (surface === "desktop") {
		await desktop(t, x);
		await t.must(`touch ${file}`, "user");
		await t.must(`/usr/lib/podos/web-desktop run -- l3afpad ${file}`);
		await until("the editor", async () => (await t.sh("DISPLAY=:0 timeout 2 icesh -f getWindowTitle", "user")).stdout.includes("layout-matrix"));
	}
	await p.context().grantPermissions(["clipboard-read", "clipboard-write"]);
	const cdp = await p.context().newCDPSession(p);
	await cdp.send("Browser.setPermission", {
		origin: new URL(x.s.url).origin, permission: { name: "keyboard-lock" }, setting: "granted",
	});
	await p.click("#m-full");
	await t.waitFor("bunix.menu.immersive.allKeys");
	const capture = async (guestLayout: string, send: () => Promise<void>, want: string) => {
		if (surface === "desktop") {
			await t.must(`DISPLAY=:0 setxkbmap -option '' -layout ${guestLayout}`, "user");
			await p.keyboard.press("Control+a");
			await p.keyboard.press("Backspace");
			await p.keyboard.press("Control+s");
			await until("empty editor file", async () => (await t.must(`wc -c <${file}`)) === "0");
		} else {
			await t.must("rm -f /tmp/layout-reader");
			await t.type(`stty raw -echo; sh -c 'echo $$ >/tmp/layout-reader; exec cat' >${file}; stty sane`);
			await until("the console reader", async () => (await t.sh("test -s /tmp/layout-reader")).exitCode === 0);
		}
		try {
			await send();
			await sleep(500);
		} finally {
			if (surface === "terminal") await t.must('kill "$(cat /tmp/layout-reader)"');
		}
		if (surface === "desktop") await p.keyboard.press("Control+s");
		let got = "";
		for (const end = Date.now() + 3000; ; await sleep(100)) {
			const r = await t.sh(`cat ${file}`);
			if (r.exitCode !== 0) throw new Error("Cannot read the guest file");
			got = r.stdout;
			if (got === want || Date.now() >= end) return got;
		}
	};
	const title = `bunix-layout-${process.pid}`;
	const markWindow = async () => {
		await p.evaluate(s => { document.title = s; }, title);
		await p.bringToFront();
	};
	const pressKey = async (key: string, scans: string, layout = "00000409") => {
		if (windows) {
			await markWindow();
			await pressLayout(title, layout, scans);
		} else await p.keyboard.press(key);
	};
	const paste = async (text: string, layout = "00000409") => {
		await p.evaluate(s => navigator.clipboard.writeText(s), text);
		await pressKey("Control+v", "1d+2f", layout);
	};
	const switchInMenu = async () => {
		for (const layout of ["us", "de", "us"]) {
			await pressKey("Control+Alt+End", "1d+38+14f");
			await p.selectOption('.dw dialog[open] label:has-text("Keyboard") select', layout + " ");
			await p.click(".dw dialog[open] button.main");
			await until("Linux selected " + layout, async () => {
				const config = await t.must("DISPLAY=:0 setxkbmap -query", "user");
				return /^layout:\s*(\S+)/m.exec(config)?.[1] === layout;
			});
			await t.waitFor("bunix.menu.immersive.allKeys && document.activeElement?.matches('#desktop [role=application]')");
			await pressKey("KeyY", "15");
		}
	};
	if (trial === "menu") {
		x.eq(await capture("us", switchInMenu, "yzy"), "yzy", "physical Y across three Keyboard choices");
		return;
	}
	if (trial === "native") return runWindowsLayoutRows(x, p, surface, capture, paste, switchInMenu);
	const text = "é @ 你好 yz";
	const send = async () => {
		if (trial === "paste") return paste(text);
		if (windows) {
			await markWindow();
			return enterGtkUnicode(title, text);
		}
		for (const character of text) {
			await p.keyboard.press("Control+Shift+u");
			await p.keyboard.type(character.codePointAt(0)!.toString(16));
			await p.keyboard.press("Enter");
		}
	};
	const got = await capture("us", send, text);
	if (got !== text && surface === "desktop") x.note(await p.evaluate("document.querySelector('#desktop').innerText"));
	x.eq(got, text, `Unicode text from ${trial}`);
	x.note(`${surface} received ${JSON.stringify(text)}`);
}

async function chooseShortcut(p: Tab["p"], chord: string): Promise<void> {
	await p.click("#hint button:last-child");
	await p.selectOption("#send-keys-list", chord);
	await p.click("#send-keys-row button");
}
async function checkConsoleShortcuts(m: Mode, x: Bench): Promise<void> {
	const { p } = m.t;
	await enter(m, x);
	await read(m, () => chooseShortcut(p, "Alt+Space"));
	x.eq(await m.t.must("od -An -tx1 /tmp/keys"), "1b 20", "console receives Alt+Space");
	x.eq(await read(m, () => chooseShortcut(p, "Ctrl+W")), SENDS["Ctrl+W"], "console receives Ctrl+W");
	x.eq(await read(m, () => chooseShortcut(p, "Ctrl+Alt+Del")), "033 [ 3 ; 7 ~", "console receives modified Delete");
}

await main({
	"paste-terminal": { run: x => layouts(x, "terminal", "paste") },
	"menu-desktop": { run: x => layouts(x, "desktop", "menu") },
	"paste-desktop": { run: x => layouts(x, "desktop", "paste") },
	"unicode-desktop": { run: x => layouts(x, "desktop", "unicode") },
	...(windows ? {
		"layouts-terminal": { run: (x: Bench) => layouts(x, "terminal") },
		"layouts-desktop": { run: (x: Bench) => layouts(x, "desktop") },
	} : {}),
	// The page must return to a window before a blocked kernel worker can answer.
	"worker-exit": { run: async x => {
		const t = await x.first(`window.Worker = class extends Worker {
			constructor(url, options) {
				super(url, options);
				if (options?.name === "kernel") window.exitWorker = this;
			}
		}`), { p } = t;
		await t.waitRunning();
		await t.waitText(PROMPT);
		await p.click("#m-full");
		await p.waitForFunction("document.fullscreenElement && document.querySelector('#hint button')");
		const workers = () => (p as typeof p & { workers(): { url(): string; evaluate(js: string): Promise<unknown> }[] }).workers();
		const kernel = workers().find(w => new URL(w.url()).pathname.endsWith("/vm-worker.js"));
		if (!kernel) throw new Error("The kernel worker is absent");
		await kernel.evaluate(`addEventListener("message", function block(e) {
			if (!e.data.exitTest) return;
			e.stopImmediatePropagation();
			removeEventListener("message", block, true);
			const flag = new Int32Array(e.data.exitTest);
			Atomics.store(flag, 0, 1);
			Atomics.wait(flag, 0, 1, 15000);
			Atomics.store(flag, 0, 2);
		}, true)`);
		await p.evaluate(`window.exitFlag = new Int32Array(new SharedArrayBuffer(4));
			exitWorker.postMessage({exitTest: exitFlag.buffer});`);
		try {
			await p.waitForFunction("window.exitFlag && Atomics.load(exitFlag, 0) === 1");
			await p.click("#hint button");
			await p.waitForFunction("!document.fullscreenElement");
			x.eq(await p.evaluate("Atomics.load(exitFlag, 0)"), 1, "left while the worker could not answer");
		} finally {
			await p.evaluate("if (window.exitFlag) { Atomics.store(exitFlag, 0, 0); Atomics.notify(exitFlag, 0); }");
		}
		await p.click("#m-full");
		await p.waitForFunction("document.fullscreenElement");
		await p.evaluate("bunix.session.sleep()");
		x.eq(await p.evaluate("bunix.session.machine.state"), "suspended", "the guest worker was released");
		await p.keyboard.press("Control+Alt+Enter");
		await p.waitForFunction("!document.fullscreenElement");
		x.eq(await p.evaluate("bunix.session.machine.state"), "suspended", "exit without starting the guest");
		await p.evaluate("bunix.session.wake()");
		await t.waitRunning();
		await p.click("#m-full");
		await p.waitForFunction("document.fullscreenElement");
		await p.evaluate("exitWorker.terminate()");
		await until("the kernel worker has ended", async () => !workers().some(w => new URL(w.url()).pathname.endsWith("/vm-worker.js")));
		await p.click("#full-exit");
		await p.waitForFunction("!document.fullscreenElement");
	} },
	// Each key goes to Linux, and none of them does its work in the browser.
	keys: { run: async (x) => {
		const m = await open(x);
		await enter(m, x);
		await until("the keys of the PC", () => m.t.p.evaluate("bunix.menu.immersive.allKeys"));
		x.match(await m.t.p.textContent("#hint"), /Ctrl\+Alt\+Enter.*Esc/, "the line that says how to leave");
		x.eq(await m.t.p.evaluate(BAR), false, "the bar in full screen");
		for (const [k, want] of Object.entries(SENDS)) {
			let front = "";
			const got = await read(m, async () => void (front = await m.press(k)));
			x.note(`${k}: ${got}${front && !front.startsWith("bunix") ? `, in front: ${front}` : ""}`);
			x.eq(got, want, k);
			x.eq(await m.t.p.evaluate(FULL), true, `full screen after ${k}`);
		}
		x.eq(await m.t.p.evaluate("document.querySelector('#hint button').checkVisibility()"), true, "the exit stays available");
		await m.end();
	} },
	// The shortcut enters and leaves, and Linux hears nothing of it.
	shortcut: { run: async (x) => {
		const m = await open(x);
		for (const name of ["Ctrl+Alt+Enter", "Ctrl+Alt+Home"]) {
			if (name.endsWith("Home")) {
				await m.t.p.click("#m-more");
				await m.t.p.click("[data-do=full]");
				await m.t.p.selectOption("#full-keys", name);
				await m.t.p.click("#d-full button[value=close]");
				await m.t.p.evaluate("bunix.screen.focus()");
			}
			const got = await read(m, async () => {
				for (const full of [true, false, true, false]) {
					await m.press(name);
					await until(`${name}: full screen ${full}`, () => m.t.p.evaluate(`(${FULL}) === ${full}`));
					await sleep(300);
				}
			});
			x.eq(got, "", `${name} in Linux`);
			x.eq(await m.t.p.evaluate(BAR), true, "the bar comes back");
		}
		await m.press("Ctrl+Alt+Enter");
		await sleep(500);
		x.eq(await m.t.p.evaluate(FULL), false, "the old shortcut does nothing");
		await m.end();
	} },
	// The user refuses the keys: full screen works, and the page says which keys stay.
	refused: { run: async (x) => {
		const m = await open(x, { "keyboard-lock": "denied" });
		await enter(m, x);
		await until("the notice", () => m.t.p.evaluate("document.getElementById('notice').dataset.id === 'keys' && !document.getElementById('notice').hidden"));
		x.match(await m.t.p.textContent("#notice-text"), /Alt\+Tab.*Windows key.*Ctrl\+W/, "the notice");
		x.eq(await m.t.p.evaluate("bunix.menu.immersive.allKeys"), false, "the keys of the PC");
		x.eq(await read(m, async () => void await m.press("F5")), SENDS.F5, "F5 goes to Linux all the same");
		await m.press("Ctrl+Alt+Enter");
		await until("the window", () => m.t.p.evaluate(`!(${FULL}) && document.getElementById('notice').hidden`));
		await m.end();
	} },
	// Linux sleeps and comes back, and the mode goes on. A Linux that is off gives the page back.
	rest: { run: async (x) => {
		const m = await open(x);
		await enter(m, x);
		await until("the keys of the PC", () => m.t.p.evaluate("bunix.menu.immersive.allKeys"));
		await until("the machine is parked", () => m.t.p.evaluate("bunix.session.machine.park({noJobs:true}).then(() => true, (e) => { if (e.code !== 'save-cancelled') throw e; return false; })"));
		x.eq(await m.t.p.evaluate(`[${FULL}, bunix.menu.immersive.allKeys]`), [true, true], "the mode while Linux rests");
		x.eq(await read(m, async () => void await m.press("Ctrl+W")), SENDS["Ctrl+W"], "after the rest");
		await m.t.p.evaluate("void bunix.session.powerOff()");
		await m.t.waitView("off");
		await until("the window", () => m.t.p.evaluate(`!(${FULL})`));
		await m.end();
	} },
	// The desktop has the same mode: each key comes to the keyboard of Linux, down and up.
	desktop: { run: async (x) => {
		const m = await open(x);
		await desktop(m.t, x);
		await enter(m, x);
		await until("the keys of the PC", () => m.t.p.evaluate("bunix.menu.immersive.allKeys"));
		for (const k of ["Esc", "F1", "F5", "F11", "F12", "Ctrl+W", "Ctrl+T", "Ctrl+N", "Ctrl+R", "Alt+Tab", "Alt+F4", "Win", "Win+D", "Ctrl+Esc"]) {
			const want = k.split("+").map((c) => CODES[c]!);
			const got = (await events(m, "keyboard", async () => void await m.press(k))).filter((e) => e.startsWith("1:") && !e.endsWith(":2"));
			x.eq(got, [...want.map((c) => `1:${c}:1`), ...want.toReversed().map((c) => `1:${c}:0`)], k);
			x.eq(await m.t.p.evaluate(FULL), true, `full screen after ${k}`);
		}
		await m.press("Ctrl+Alt+Enter");
		await until("the window", () => m.t.p.evaluate(`!(${FULL}) && ${BAR}`));
		x.eq(await m.t.p.evaluate("document.activeElement?.getAttribute('role')"), "application", "the desktop keeps the keyboard");
		await m.end();
	} },
	"console-codes": { run: async x => {
		const m = await open(x);
		try {
			await enter(m, x);
			const bytes = { "Control+Alt+Delete": "033 [ 3 ; 7 ~", "Alt+F4": "033 [ 1 ; 3 S", "Control+Escape": "033", "Control+Shift+Escape": "033", "Meta+l": "", "Meta+d": "" };
			for (const [chord, expected] of Object.entries(bytes)) {
				const got = await read(m, () => m.t.p.keyboard.press(chord));
				x.eq(got, expected, chord);
			}
		} finally {
			await m.end();
		}
	} },
	"send-keys-terminal": { run: async x => {
		const m = await open(x);
		await checkConsoleShortcuts(m, x).finally(() => m.end());
	} },
	"send-keys": { run: async x => {
		const m = await open(x), { p } = m.t;
		try {
			await checkConsoleShortcuts(m, x);
			await p.click("#full-exit");
			await until("the window", () => p.evaluate(`!(${FULL})`));
			await desktop(m.t, x);
			await enter(m, x);
			for (const [chord, want] of [
				["Print Screen", ["1:99:1", "1:99:0"]],
				["Win+Space", ["1:125:1", "1:57:1", "1:57:0", "1:125:0"]],
				["Alt+Space", ["1:56:1", "1:57:1", "1:57:0", "1:56:0"]],
			] as const) {
				x.eq((await events(m, "keyboard", () => chooseShortcut(p, chord))).filter(e => e.startsWith("1:")), want, chord);
			}
			const got = (await events(m, "keyboard", () => chooseShortcut(p, "Win+L"))).filter(e => e.startsWith("1:"));
			x.eq(got, ["1:125:1", "1:38:1", "1:38:0", "1:125:0"], "guest desktop receives and releases Win+L");
		} finally {
			await m.end();
		}
	} },
	"held-focus": { run: async x => {
		const m = await open(x), { p } = m.t;
		try {
			await desktop(m.t, x);
			const keys = p.keyboard as typeof p.keyboard & { down(k: string): Promise<void>; up(k: string): Promise<void> };
			const got = await events(m, "keyboard", async () => {
				for (const full of [true, false]) {
					await keys.down("Control");
					await keys.down("Alt");
					await keys.press("Enter");
					await until("full screen changes with modifiers down", () => p.evaluate(`(${FULL}) === ${full}`));
					await keys.up("Alt");
					await keys.up("Control");
				}
				await keys.down("Shift");
				const other = await p.context().newPage();
				try {
					await (await p.context().newCDPSession(p)).send("Emulation.setFocusEmulationEnabled", { enabled: false });
					await other.bringToFront();
					await until("the desktop lost focus", () => p.evaluate("!document.hasFocus()"));
					await other.keyboard.press("KeyB");
				} finally {
					await other.close();
					await p.bringToFront();
					await keys.up("Shift");
				}
				await keys.press("KeyA");
			});
			const held = new Set<number>(), pressed = new Set<number>();
			for (const event of got) {
				const [type, code, value] = event.split(":").map(Number);
				if (type !== 1) continue;
				if (value === 1) {
					held.add(code!);
					pressed.add(code!);
					if (code === 30) x.eq([...held], [30], "A after the return has no modifier");
				}
				if (value === 0) held.delete(code!);
			}
			x.eq([...pressed].sort(), [29, 56, 42, 30].sort(), "only the modifiers and A reached Linux");
			x.eq([...held], [], "all keys came up");
		} finally {
			await m.end();
		}
	} },
	// The option: the pointer stays on the desktop in full screen, and Ctrl+Alt+End frees it.
	pointer: { run: async (x) => {
		const m = await open(x), { p } = m.t, inside = () => p.evaluate("document.pointerLockElement?.getAttribute('role') === 'application'");
		try {
			await desktop(m.t, x);
			await m.press("Ctrl+Alt+End");
			await p.click('.dw dialog[open] label:has-text("keep the pointer") input');
			await p.click(".dw dialog[open] button.main");
			x.eq(await inside(), false, "in a window the pointer is free");
			await m.press("Ctrl+Alt+Enter");
			const capturedOnEntry = await until("pointer capture on entry", inside).then(() => true, () => false);
			if (!capturedOnEntry) {
				await p.click('#desktop [role="application"]');
				await until("pointer capture after a desktop click", inside);
			}
			// Linux gets places, and the last one is where the page draws the pointer.
			const got = (await events(m, "tablet", async () => {
				for (let i = 1; i <= 20; i++) await (p as unknown as { mouse: { move(x: number, y: number): Promise<void> } }).mouse.move(300 + i * 10, 300);
			})).filter((e) => e.startsWith("3:0:")).map((e) => Number(e.split(":")[2]));
			x.ok(got.length > 3 && got.every((v, i) => !i || v > got[i - 1]!), `the pointer goes to the right: ${got}`);
			await m.press("Ctrl+Alt+End");
			await until("the pointer is free for the settings", async () => !(await inside()));
			await p.click(".dw dialog[open] button.main");
			await until("the pointer is inside again", inside);
			await m.press("Ctrl+Alt+Enter");
			await until("the window, and a free pointer", async () => !(await inside()) && await p.evaluate(`!(${FULL})`));
			x.ok(capturedOnEntry, "A desktop click was required on entry. Capture after the click, movement, release and exit passed.");
		} finally {
			await m.end();
		}
	} },
	// The user chose another screen. The browser of the test has two.
	...(windows ? {} : { screens: { run: async (x: Bench) => {
		const m = await open(x, { "window-management": "granted" }, ["--screen-info={1000x700}{1200x800}"]);
		x.eq(await m.t.p.evaluate("[screen.isExtended, screen.width]"), [true, 1000], "the test needs two screens");
		await m.t.p.click("#m-more");
		await m.t.p.click("[data-do=full]");
		await until("two screens to choose", () => m.t.p.evaluate("document.getElementById('full-screen').options.length === 3"));
		await m.t.p.selectOption("#full-screen", await m.t.p.evaluate("document.getElementById('full-screen').options[2].value"));
		await m.t.p.click("#full-go");
		// The size of `screen` is one that the test interface sets.
		let there = "";
		await until("full screen on the other one", async () => /^true 1000 1200/.test(there = await m.t.p.evaluate(`getScreenDetails().then((d) => [${FULL}, d.currentScreen.left, d.currentScreen.width].join(" "))`))).catch((e: Error) => { throw new Error(`${e.message}: ${there}`); });
		await m.press("Ctrl+Alt+Enter");
		await until("the window", () => m.t.p.evaluate(`!(${FULL})`));
	} } }),
	...(windows ? {
		// Another window takes the front, as after a sleep of the PC: when the browser is back, the keys go to Linux again.
		focus: { run: async (x: Bench) => {
			const m = await open(x), other = spawn("notepad.exe", { stdio: "ignore" });
			try {
				await enter(m, x);
				await until("the keys of the PC", () => m.t.p.evaluate("bunix.menu.immersive.allKeys"));
				await until("Notepad is in front", async () => /Notepad/.test(await m.other("Untitled")));
				await sleep(1000);
				x.note(`while Notepad is in front: full screen ${await m.t.p.evaluate(FULL)}, all keys ${await m.t.p.evaluate("bunix.menu.immersive.allKeys")}`);
				for (const k of ["Esc", "Ctrl+W", "Ctrl+N"]) x.eq(await read(m, async () => void await m.press(k)), SENDS[k], `${k} after the return`);
				x.eq(await m.t.p.evaluate(FULL), true, "full screen after the return");
			} finally {
				other.kill();
				await m.end();
			}
		} },
		// In the way of the browser: hold Esc. A short one stays in Linux (case "keys").
		hold: { run: async (x: Bench) => {
			const m = await open(x);
			await enter(m, x);
			await until("the keys of the PC", () => m.t.p.evaluate("bunix.menu.immersive.allKeys"));
			await m.press("Esc", 2500);
			await until("the window", () => m.t.p.evaluate(`!(${FULL}) && ${BAR}`), 5000);
			await m.end();
		} },
	} : {}),
});
