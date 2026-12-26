// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";
import type { BrowserContext, Page } from "playwright-core";
import { compositionCommit, traceLayoutInput } from "../immersive-input.ts";
import { isShortcut } from "../../src/shortcuts.ts";
import { layoutControlIssue, logText, pressLayout } from "../keys-windows.ts";

const windows = process.platform === "win32";
// Evaluate through the browser test session. The page policy blocks eval in page scripts.
async function wait(p: Page, expression: string): Promise<void> {
	for (const end = Date.now() + 8000; !await p.evaluate(expression); ) {
		if (Date.now() >= end) throw new Error(`Timed out: ${expression}`);
		await new Promise(ok => setTimeout(ok, 50));
	}
}
type Options = { screens?: boolean; pending?: boolean; headed?: boolean; windowsKeys?: boolean };
async function controls(o: Options, run: (p: Page, ctx: BrowserContext) => Promise<void>): Promise<void> {
	const require = createRequire(import.meta.url), modules = resolve(process.env.NODE_PATH_DIR ?? "node_modules");
	const { chromium } = require(resolve(modules, "playwright-core")) as typeof import("playwright-core");
	const { build } = require(resolve(modules, "esbuild")) as typeof import("esbuild");
	const js = await build({ stdin: { contents: `
		import { Immersive } from "./app/src/immersive.ts";
		const target = document.querySelector("#term");
		target.tabIndex = 0;
		target.onkeydown = e => e.stopImmediatePropagation();
		window.received = [];
		window.app = { session: {}, screen: { term: { paste: text => window.received.push(text) } },
			desktop: { focus() { target.focus(); } }, note() {} };
		window.mode = new Immersive(window.app);
	`, resolveDir: process.cwd() }, bundle: true, write: false });
	const ctx = await chromium.launchPersistentContext("", {
		executablePath: process.env.CHROME, headless: !o.headed, viewport: null,
		args: o.screens ? ["--screen-info={1000x700}{1200x800}"] : [],
	});
	try {
		const p = ctx.pages()[0] ?? await ctx.newPage(), origin = "http://localhost";
		if (o.windowsKeys) await p.addInitScript("Object.defineProperty(navigator, 'platform', {value: 'Win32'})");
		if (o.pending) await p.addInitScript(`
			Object.defineProperty(navigator, "keyboard", { value: {
				lock() { window.pending = true; return new Promise(ok => window.finish = ok); },
				unlock() { window.unlocked = true; }
			}});
		`);
		const html = readFileSync("app/page/index.html", "utf8")
			.replace(/<script[^>]*><\/script>/g, "").replace('data-view="wait"', 'data-view="machine"')
			.replace(/<link[^>]*>/g, "").replace("</body>", '<script src="/controls.js"></script></body>');
		await p.route(origin + "/test", r => r.fulfill({ contentType: "text/html", body: html }));
		await p.route(origin + "/controls.js", r => r.fulfill({ contentType: "text/javascript", body: js.outputFiles[0]!.text }));
		if (o.screens) await (await ctx.newCDPSession(p)).send("Browser.setPermission", {
			origin, permission: { name: "window-management" }, setting: "granted",
		});
		await p.goto(origin + "/test");
		await run(p, ctx);
	} finally {
		await ctx.close();
	}
}

test("keep exact Unicode text in the Windows result table", () => {
	for (const value of [null, "", " ", "é", "你", "e\u0301", "😀"]) {
		assert.match(logText(value), /^[ -~]+$/);
		assert.equal(JSON.parse(logText(value)), value);
	}
});

test("require Windows text evidence for each native layout result", () => {
	assert.match(layoutControlIssue("layout", "z", "y", ""), /expected text/);
	assert.equal(layoutControlIssue("layout", "é", "é", ""), "");
	const dead = [{ code: "Quote", key: "Dead" }, { code: "KeyE", key: "e" }];
	assert.equal(layoutControlIssue("dead key", "é", "e", "", dead), "");
	assert.match(layoutControlIssue("dead key", "é", "é", "", dead.slice(1)), /dead key/);
	assert.match(layoutControlIssue("dead key", "é", "wrong", "", dead), /expected text/);
	assert.match(layoutControlIssue("IME", "你", "你", ""), /did not commit/);
	assert.equal(layoutControlIssue("IME", "你", "你", "你"), "");
	const compose = [{ code: "ControlRight", key: "Control" }, { code: "Quote", key: "'" }, { code: "KeyE", key: "e" }];
	assert.equal(layoutControlIssue("Linux Compose", "é", "'e", "", compose), "");
	assert.match(layoutControlIssue("Linux Compose", "é", "'e", "", compose.slice(1)), /Compose sequence/);
	assert.match(layoutControlIssue("Linux Compose", "é", "'e", "", [{ code: "ControlLeft", key: "Control" }, ...compose.slice(1)]), /Compose sequence/);
	assert.match(layoutControlIssue("Linux Compose", "é", null, ""), /not measured/);
});

test("AltGr and composition keep their physical Space key", () => {
	const key = { code: "Space", ctrlKey: true, altKey: true, shiftKey: false, metaKey: false };
	assert.equal(isShortcut(key, "Ctrl+Alt+Space"), true);
	assert.equal(isShortcut({ ...key, getModifierState: k => k === "AltGraph" }, "Ctrl+Alt+Space"), false);
	for (const input of [{ isComposing: true }, { key: "Process" }, { key: "Dead" }, { keyCode: 229 }]) {
		assert.equal(isShortcut({ ...key, ...input }, "Ctrl+Alt+Space"), false);
	}
});

test("leave full screen with a pending lock and no guest connection", { skip: !process.env.CHROME }, async () => {
	await controls({ pending: true }, async (p, ctx) => {
		assert.equal(await p.evaluate("window.pending === undefined && document.querySelector('#hint').hidden"), true);
		await p.click("#m-full");
		await wait(p, "window.pending");
		assert.match(await p.textContent("#hint") ?? "", /Ctrl\+Alt\+Enter.*Esc/);
		const cdp = await ctx.newCDPSession(p);
		const tree = await cdp.send("Accessibility.getFullAXTree");
		assert.ok(tree.nodes.some(n => n.role?.value === "button" && n.name?.value === "Leave full screen"));
		await p.getByRole("button", { name: "Leave full screen" }).click();
		await wait(p, "!document.fullscreenElement && window.unlocked");
		await p.evaluate("finish()");
		assert.equal(await p.evaluate("mode.allKeys"), false);
		await p.keyboard.press("Control+Alt+Enter");
		await wait(p, "document.fullscreenElement && document.activeElement.id === 'term'");
		await p.keyboard.press("Control+Alt+Enter");
		await wait(p, "!document.fullscreenElement && document.querySelector('#hint').hidden");
	});
});

test("leave full screen directly from Send keys with a pending keyboard lock", { skip: !process.env.CHROME }, async () => {
	await controls({ pending: true }, async p => {
		await p.click("#m-full");
		await wait(p, "window.pending");
		await p.getByRole("button", { name: "Send keys", exact: true }).click();
		const settings = p.getByRole("dialog", { name: "Full screen and keyboard" });
		const exit = settings.getByRole("button", { name: "Leave full screen", exact: true });
		assert.equal(await exit.count(), 1);
		await exit.focus();
		await p.keyboard.press("Enter");
		await wait(p, "!document.fullscreenElement && !document.querySelector('#d-full').open");
		await p.evaluate("mode.settings()");
		assert.equal(await settings.getByRole("button", { name: "Enter full screen" }).isVisible(), true);
	});
});

test("leave full screen inside a guest dialog that takes the keyboard", { skip: !process.env.CHROME }, async () => {
	await controls({ pending: true }, async p => {
		await p.click("#m-full");
		await wait(p, "window.pending");
		await p.evaluate(() => {
			const dialog = document.createElement("dialog");
			dialog.setAttribute("aria-label", "Guest settings");
			dialog.addEventListener("keydown", e => e.stopPropagation());
			document.body.append(dialog);
			dialog.showModal();
		});
		const dialog = p.getByRole("dialog", { name: "Guest settings" });
		const exit = dialog.getByRole("button", { name: "Leave full screen" });
		await exit.click({ timeout: 2000 });
		await wait(p, "!document.fullscreenElement");
		await exit.waitFor({ state: "detached", timeout: 2000 });
		assert.equal(await dialog.isVisible(), true);
	});
});

test("discard a shortcut selected for a previous Linux session", { skip: !process.env.CHROME }, async () => {
	await controls({}, async p => {
		await p.evaluate("app.typed = { input: keys => received.push(keys) }; mode.settings()");
		await p.selectOption("#send-keys-list", "Ctrl+Alt+Del");
		await p.evaluate("app.session = {}");
		await p.click("#send-keys-row button");
		assert.deepEqual(await p.evaluate("received"), []);
		await p.evaluate("mode.settings()");
		await p.selectOption("#send-keys-list", "Ctrl+Alt+Del");
		await p.click("#send-keys-row button");
		assert.deepEqual(await p.evaluate("received"), ["\x1b[3;7~"]);
	});
});

test("send only the text the user confirms to the same Linux session", { skip: !process.env.CHROME }, async () => {
	await controls({}, async p => {
		const field = p.getByRole("textbox", { name: "Text to send to Linux" });
		const send = p.getByRole("button", { name: "Send text", exact: true });
		await p.evaluate("mode.settings()");
		assert.equal(await send.isDisabled(), true);
		await field.fill("discard this text");
		await p.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click();
		await wait(p, "!document.querySelector('#d-full textarea')");
		await p.evaluate("mode.settings()");
		assert.equal(await field.inputValue(), "");
		await field.fill("é @ 你好 yz");
		await send.click();
		await wait(p, "!document.querySelector('#d-full textarea')");
		assert.deepEqual(await p.evaluate("received"), ["é @ 你好 yz"]);
		await p.evaluate("mode.settings()");
		await field.fill("for the previous machine");
		await p.evaluate("app.session = {}");
		await send.click();
		assert.deepEqual(await p.evaluate("received"), ["é @ 你好 yz"]);
	});
});

test("keep the text field when Send keys opens again before the close event", { skip: !process.env.CHROME }, async () => {
	await controls({}, async p => {
		await p.evaluate(`mode.settings();
			document.querySelector("#d-full textarea").value = "discard";
			const d = document.querySelector("#d-full");
			d.addEventListener("close", () => window.closedOnce = true, { once: true });
			d.close();
			mode.settings();`);
		await wait(p, "window.closedOnce");
		const field = p.getByRole("textbox", { name: "Text to send to Linux" });
		assert.equal(await field.count(), 1);
		assert.equal(await field.inputValue(), "");
		await field.fill("你");
		await p.getByRole("button", { name: "Send text" }).click();
		assert.deepEqual(await p.evaluate("received"), ["你"]);
	});
});

test("send committed input once and discard a cancelled composition", { skip: !process.env.CHROME }, async () => {
	await controls({}, async (p, ctx) => {
		await p.evaluate("mode.settings()");
		const field = p.getByRole("textbox", { name: "Text to send to Linux" });
		const send = p.getByRole("button", { name: "Send text", exact: true });
		const cdp = await ctx.newCDPSession(p);
		const compose = (text: string) => cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
		await field.focus();
		await compose("ni");
		assert.equal(await field.inputValue(), "ni");
		assert.equal(await send.isDisabled(), true);
		await compose("");
		assert.equal(await field.inputValue(), "");
		assert.equal(await send.isDisabled(), true);
		await compose("ni");
		await cdp.send("Input.insertText", { text: "你" });
		assert.equal(await field.inputValue(), "你");
		assert.deepEqual(await p.evaluate("received"), []);
		await send.click();
		assert.deepEqual(await p.evaluate("received"), ["你"]);
	});
});

test("keep the commit when a later composition is cancelled on the same field", { skip: !process.env.CHROME }, async () => {
	await controls({}, async (p, ctx) => {
		await p.evaluate("mode.settings()");
		const field = p.getByRole("textbox", { name: "Text to send to Linux" });
		await field.focus();
		const cdp = await ctx.newCDPSession(p);
		const compose = (text: string) => cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
		await traceLayoutInput(p, async () => {
			await compose("ni");
			await cdp.send("Input.insertText", { text: "你" });
			await compose("a");
			await compose("");
			await field.evaluate(el => el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "wrong" })));
		}, ({ events }) => {
			assert.deepEqual(events.filter(e => e.type === "compositionend").map(e => e.data), ["你", "", "wrong"]);
			assert.equal(compositionCommit(events), "你");
			assert.ok(events.some(e => e.type === "input" && e.data === "你"));
		});
		assert.equal(await field.inputValue(), "你");
		assert.equal(await p.evaluate("'finishLayoutTrace' in window"), false);
	});
});

test("use the selected exit shortcut when storage is full", { skip: !process.env.CHROME }, async () => {
	await controls({ pending: true }, async p => {
		await p.evaluate(`Storage.prototype.setItem = () => { throw new DOMException("Full", "QuotaExceededError"); };
			mode.settings();`);
		await p.selectOption("#full-keys", "Ctrl+Alt+Home");
		await p.click("#full-go");
		await wait(p, "document.fullscreenElement && window.pending");
		assert.match(await p.textContent("#hint") ?? "", /Ctrl\+Alt\+Home/);
		await p.getByRole("button", { name: "Send keys", exact: true }).click();
		await p.selectOption("#full-keys", "Ctrl+Alt+Space");
		await p.keyboard.press("Escape");
		assert.equal(await p.getByRole("button", { name: "Leave full screen" }).getAttribute("aria-keyshortcuts"), "Control+Alt+Space");
		await p.keyboard.press("Control+Alt+Space");
		await wait(p, "!document.fullscreenElement");
	});
});

test("keep a held exit key out of Linux after Ctrl and Alt come up", { skip: !process.env.CHROME }, async () => {
	await controls({ pending: true }, async p => {
		await p.evaluate(`{
			window.enterEvents = [];
			const box = document.querySelector("#term");
			for (const kind of ["keydown", "keyup"]) box.addEventListener(kind, e => {
				if (e.code === "Enter") enterEvents.push(kind);
			}, true);
			box.focus();
		}`);
		await p.keyboard.down("Control");
		await p.keyboard.down("Alt");
		await p.keyboard.down("Enter");
		await wait(p, "document.fullscreenElement && window.pending");
		await p.keyboard.up("Alt");
		await p.keyboard.up("Control");
		await p.keyboard.down("Enter");
		await p.keyboard.up("Enter");
		assert.deepEqual(await p.evaluate("enterEvents"), []);
		await p.keyboard.press("Enter");
		assert.deepEqual(await p.evaluate("enterEvents"), ["keydown", "keyup"]);
	});
});

test("name the Windows shortcuts and offer the keys each Linux input can receive", { skip: !process.env.CHROME }, async () => {
	await controls({ windowsKeys: true }, async p => {
		const hint = p.locator("#full-windows-keys");
		assert.equal(await hint.isVisible(), true);
		assert.match(await hint.innerText(), /Ctrl\+Alt\+Del.*Print Screen.*Alt\+Space.*Send keys.*Ctrl\+V/);
		await p.evaluate("mode.settings()");
		const names = () => p.locator("#send-keys-list option").allTextContents();
		assert.ok((await names()).includes("Alt+Space"));
		assert.ok(!(await names()).includes("Print Screen"));
		assert.ok(!(await names()).includes("Win+Space"));
		assert.match(await p.locator("#send-keys-row").innerText(), /Print Screen.*Linux desktop/);
		await p.evaluate("document.querySelector('#d-full').close(); document.querySelector('#desktop').hidden = false; mode.settings()");
		assert.match(await p.locator("#send-keys-row").innerText(), /click the desktop.*Ctrl\+Alt\+End frees it.*Keyboard/);
		assert.ok((await names()).includes("Print Screen"));
		assert.ok((await names()).includes("Win+Space"));
		assert.ok((await names()).includes("Alt+Space"));
	});
});

/** Use the same accessible button object that Windows exposes to assistive technology. */
async function invokeAccessibleExit(title: string): Promise<void> {
	if (!/^bunix-layout-[0-9]+$/.test(title)) throw new Error("Invalid test window title");
	const command = `$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$root = [Windows.Automation.AutomationElement]::RootElement
$children = [Windows.Automation.TreeScope]::Children
$all = [Windows.Automation.Condition]::TrueCondition
$named = New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::NameProperty, 'Leave full screen')
$until = [DateTime]::UtcNow.AddSeconds(8)
do {
    foreach ($window in $root.FindAll($children, $all)) {
        if (!$window.Current.Name.StartsWith('${title}')) { continue }
        $exitButton = $window.FindFirst([Windows.Automation.TreeScope]::Descendants, $named)
        if ($exitButton -and $exitButton.Current.ControlType -eq [Windows.Automation.ControlType]::Button) {
            $exitButton.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
            exit 0
        }
    }
    Start-Sleep -Milliseconds 200
} while ([DateTime]::UtcNow -lt $until)
throw 'Windows did not expose the Leave full screen button'`;
	await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(command, "utf16le").toString("base64")], {timeout: 15_000});
}

test("leave through Windows UI Automation while keyboard access is pending", { skip: !windows || !process.env.CHROME }, async () => {
	await controls({ pending: true, headed: true }, async p => {
		const title = `bunix-layout-${process.pid}`;
		await p.evaluate(s => { document.title = s; }, title);
		assert.equal(await p.locator("#m-full").getAttribute("aria-describedby"), "full-windows-keys");
		assert.equal(await p.locator("#full-windows-keys").isVisible(), true);
		assert.match(await p.textContent("#full-windows-keys") ?? "", /Ctrl\+Alt\+Del.*Send keys/);
		await p.click("#m-full");
		await wait(p, "window.pending");
		await invokeAccessibleExit(title);
		await wait(p, "!document.fullscreenElement && document.querySelector('#hint').hidden");
	});
});

test("German AltGr+Space reaches the focused app and left Ctrl+Alt+Space leaves Edge", { skip: !windows || !process.env.CHROME }, async () => {
	await controls({ headed: true }, async (p, ctx) => {
		const title = `bunix-layout-${process.pid}`;
		await (await ctx.newCDPSession(p)).send("Browser.setPermission", {
			origin: "http://localhost", permission: {name: "keyboard-lock"}, setting: "granted",
		});
		await p.evaluate(s => { document.title = s; }, title);
		await p.evaluate(`window.spaceEvents = [];
			for (const type of ["keydown", "keyup"]) document.querySelector("#term").addEventListener(type, e => {
				if (e.isTrusted && e.code === "Space") spaceEvents.push(type);
			}, true);
			mode.settings()`);
		await p.selectOption("#full-keys", "Ctrl+Alt+Space");
		await p.bringToFront();
		await p.click("#full-go");
		await wait(p, "mode.allKeys && document.activeElement.id === 'term'");
		await pressLayout(title, "00000407", "138+39");
		assert.deepEqual(await p.evaluate("spaceEvents"), ["keydown", "keyup"]);
		assert.equal(await p.evaluate("mode.allKeys"), true);
		await pressLayout(title, "00000407", "1d+38+39");
		await wait(p, "!document.fullscreenElement");
		assert.deepEqual(await p.evaluate("spaceEvents"), ["keydown", "keyup"]);
	});
});

test("hold the physical Escape key to leave locked Edge", { skip: !windows || !process.env.CHROME }, async () => {
	await controls({ headed: true }, async (p, ctx) => {
		assert.ok(await p.evaluate(() => navigator.userAgent.includes("Edg/")), "This trial needs Edge");
		const title = `bunix-layout-${process.pid}`;
		await p.evaluate(s => { document.title = s; }, title);
		await (await ctx.newCDPSession(p)).send("Browser.setPermission", {
			origin: "http://localhost", permission: { name: "keyboard-lock" }, setting: "granted",
		});
		await p.bringToFront();
		await p.click("#m-full");
		await wait(p, "mode.allKeys");
		await pressLayout(title, "00000409", "01", 2500);
		await wait(p, "!document.fullscreenElement && document.querySelector('#hint').hidden");
	});
});

test("keep the chosen screen when an earlier permission check finishes late", { skip: !process.env.CHROME || process.platform !== "linux" }, async () => {
	await controls({ screens: true }, async p => {
		await p.evaluate(`{
			const query = navigator.permissions.query.bind(navigator.permissions);
			navigator.permissions.query = descriptor => descriptor.name === "window-management"
				? new Promise(resolve => window.finishQuery = () => resolve({ state: "prompt" }))
				: query(descriptor);
			mode.settings();
		}`);
		await p.click("#full-find");
		await wait(p, "document.querySelector('#full-screen').options.length === 3");
		const [selected] = await p.selectOption("#full-screen", { index: 2 });
		await p.evaluate("finishQuery()");
		const list = p.locator("#full-screen");
		assert.equal(await list.isEnabled(), true);
		assert.equal(await list.inputValue(), selected);
	});
});

test("pass the selected display to Chromium and report its actual placement", { skip: !process.env.CHROME || process.platform !== "linux" }, async () => {
	await controls({ screens: true }, async (p, ctx) => {
		// Use the same window, origin, permission and virtual screens for the browser control.
		const start = p.url();
		const control = new URL("/bare-screen", start).href;
		await p.route(control, r => r.fulfill({ contentType: "text/html", body: "<button>Enter</button>" }));
		await p.goto(control);
		await p.evaluate(`getScreenDetails().then(d => {
			document.querySelector('button').onclick = () =>
				document.documentElement.requestFullscreen({ screen: d.screens[1], navigationUI: 'hide' });
		})`);
		const left = () => p.evaluate<number>("getScreenDetails().then(d => d.currentScreen.left)");
		assert.equal(await left(), 0);
		await p.click("button");
		await wait(p, "document.fullscreenElement");
		// Window placement can follow fullscreenchange. Allow the same interval in both trials.
		const placement = async () => {
			await p.waitForFunction("getScreenDetails().then(d => d.currentScreen.left === 1000)", undefined, { timeout: 2000 })
				.catch((e: Error) => { if (e.name !== "TimeoutError") throw e; });
			return left();
		};
		const bare = await placement();
		await p.evaluate(() => document.exitFullscreen());
		await wait(p, "!document.fullscreenElement && window.screenX < 1000");
		await p.goto(start);
		assert.equal(await left(), 0);
		await p.evaluate(`{
			const full = Element.prototype.requestFullscreen;
			Element.prototype.requestFullscreen = function(options) {
				window.requested = options.screen;
				return full.call(this, options);
			};
			mode.settings();
		}`);
		await wait(p, "document.querySelector('#full-screen').options.length === 3");
		await p.evaluate(() => {
			Storage.prototype.setItem = () => { throw new DOMException("Storage is full", "QuotaExceededError"); };
		});
		await p.selectOption("#full-screen", { index: 2 });
		await p.click("#full-go");
		await wait(p, "document.fullscreenElement");
		const target = await p.evaluate("getScreenDetails().then(d => requested === d.screens[1])");
		const current = await placement();
		console.log(`Requested screen at 1000. Bare page at ${bare}. Linux page at ${current}.`);
		if (bare === 1000) assert.equal(current, bare, "the Linux page must honor the screen that the bare page used");
		assert.ok(target, "the native request receives the actual second ScreenDetailed object");
		if (current !== 1000) await wait(p, "document.querySelector('#hint').textContent.includes('move the window there')");
		await p.getByRole("button", { name: "Leave full screen" }).click();
		await wait(p, "!document.fullscreenElement");
		const cdp = await ctx.newCDPSession(p);
		const { windowId } = await cdp.send("Browser.getWindowForTarget");
		await cdp.send("Browser.setWindowBounds", { windowId, bounds: { left: 1020, top: 10, width: 900, height: 600 } });
		await wait(p, "getScreenDetails().then(d => d.currentScreen.left === 1000)");
		await p.click("#m-full");
		await wait(p, "getScreenDetails().then(d => document.fullscreenElement && d.currentScreen.left === 1000)");
		await p.getByRole("button", { name: "Leave full screen" }).click();
		await wait(p, "!document.fullscreenElement");
		console.log("Entered and left on the second display after moving the window.");
	});
});

test("leave full screen on a second display reported by Windows", { skip: !windows || !process.env.CHROME }, async t => {
	await controls({ headed: true }, async (p, ctx) => {
		assert.ok(await p.evaluate(() => navigator.userAgent.includes("Edg/")));
		await (await ctx.newCDPSession(p)).send("Browser.setPermission", {
			origin: "http://localhost", permission: { name: "window-management" }, setting: "granted",
		});
		const screens = await p.evaluate<{ count: number; other: number }>(`getScreenDetails().then(d => ({
			count: d.screens.length, other: d.screens.findIndex(s => s !== d.currentScreen)
		}))`);
		if (screens.count < 2) return t.skip(`Windows reported ${screens.count} display. A second display is required.`);
		assert.ok(screens.other >= 0);
		await p.evaluate("mode.settings()");
		await wait(p, `document.querySelector('#full-screen').options.length === ${screens.count + 1}`);
		await p.selectOption("#full-screen", { index: screens.other + 1 });
		await p.click("#full-go");
		try {
			await wait(p, `getScreenDetails().then(d => document.fullscreenElement && d.currentScreen === d.screens[${screens.other}])`);
		} finally {
			if (await p.evaluate("!!document.fullscreenElement")) {
				await p.getByRole("button", { name: "Leave full screen", exact: true }).click();
				await wait(p, "!document.fullscreenElement");
			}
		}
	});
});
