// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { logText, pressLayout } from "../keys-windows.ts";

test("compare Windows dead keys and Pinyin in a native Edge field before and after keyboard lock", {
	skip: process.platform !== "win32" || !process.env.CHROME,
	timeout: 120_000,
}, async () => {
	const modules = resolve(process.env.NODE_PATH_DIR ?? "node_modules");
	const { chromium } = createRequire(import.meta.url)(resolve(modules, "playwright-core")) as typeof import("playwright-core");
	const query = "$ErrorActionPreference='Stop'; $tips=@((Get-WinUserLanguageList).InputMethodTips); " +
		"[bool]($tips -match '^0804:.*FA550B04-5AD7-411F-A5AC-CA038EC515D7')";
	const { stdout } = await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", query], {timeout: 15_000});
	console.log("Microsoft Pinyin is in the Windows user's input list:", stdout.trim());
	const profile = String.raw`HKLM:\SOFTWARE\Microsoft\CTF\TIP\{81D4E9C9-1D3B-41BC-9E6C-4B40BF79E35E}\LanguageProfile\0x00000804\{FA550B04-5AD7-411F-A5AC-CA038EC515D7}`;
	const registered = await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `Test-Path -LiteralPath '${profile}'`], {timeout: 15_000, windowsHide: true});
	console.log("Microsoft Pinyin has a registered Simplified Chinese profile:", registered.stdout.trim());
	const ctx = await chromium.launchPersistentContext("", { executablePath: process.env.CHROME, headless: false });
	try {
		const p = ctx.pages()[0] ?? await ctx.newPage(), title = `bunix-layout-${process.pid}`, origin = "http://localhost";
		await p.route(origin + "/text", r => r.fulfill({contentType: "text/html", body: `<title>${title}</title><button>Full screen</button><textarea></textarea>`}));
		await p.goto(origin + "/text");
		assert.ok(await p.evaluate(() => navigator.userAgent.includes("Edg/")));
		await (await ctx.newCDPSession(p)).send("Browser.setPermission", {origin, permission: {name: "keyboard-lock"}, setting: "granted"});
		await p.evaluate(`window.trace = [];
			for (const type of ["keydown", "beforeinput", "compositionstart", "compositionend"]) {
				document.querySelector("textarea").addEventListener(type, e => {
					if (e.isTrusted) trace.push([type, e.code || "", e.key || "", e.data || ""]);
				});
			}
			document.querySelector("button").onclick = async () => {
				await document.documentElement.requestFullscreen();
				await navigator.keyboard.lock();
				document.body.dataset.locked = "yes";
			};`);
		await p.bringToFront();
		for (const mode of ["window", "locked"]) {
			if (mode === "locked") {
				await p.click("button");
				await p.waitForFunction("document.body.dataset.locked === 'yes'");
			}
			// A tap of Shift switches Pinyin between English and Chinese. A second tap restores the mode.
			for (const [layout, keys] of [["00000407", "0d 12"], ["00020409", "28 12"], ["00000804", "31 17 39"], ["00000804", "2a 31 17 39 2a"]] as const) {
				await p.evaluate("document.querySelector('textarea').value = ''; document.querySelector('textarea').focus(); trace.length = 0");
				await pressLayout(title, layout, keys);
				const value = await p.locator("textarea").inputValue();
				const trace = await p.evaluate<string>("JSON.stringify(trace)");
				console.log([mode, layout, keys, logText(value), logText(trace)].join(" | "));
			}
		}
	} finally {
		await ctx.close();
	}
});

test("measure physical keys and paste after a reference field fails", async t => {
	const { runWindowsLayoutRows } = await import("../keys-windows.ts");
	const failures: string[] = [], attempts: string[] = [];
	const log = t.mock.method(console, "log", () => {});
	const page = {
		evaluate: async (fn: unknown) => typeof fn === "function" ? { target: "TEXTAREA", events: [] } : true,
		click: async () => { attempts.push("field"); throw new Error("field unavailable"); },
		bringToFront: async () => { attempts.push("direct"); throw new Error("foreground unavailable"); },
	};
	const bench = {
		eq: (actual: unknown, expected: unknown) => {
			if (Array.isArray(actual)) failures.push(...actual);
			else assert.equal(actual, expected);
		},
	};
	await runWindowsLayoutRows(bench,
		page as unknown as Parameters<typeof runWindowsLayoutRows>[1], "terminal",
		async (_layout, send, want) => { await send(); return want; },
		async () => { attempts.push("paste"); }, async () => assert.fail("Unexpected desktop action"));
	const rows = log.mock.calls.map(call => String(call.arguments[0])).filter(line => line.startsWith("terminal |"));
	assert.equal(rows.length, 8);
	assert.deepEqual(attempts, rows.flatMap(() => ["field", "direct", "paste"]));
	assert.equal(failures.filter(line => line.includes("Send text: field unavailable")).length, rows.length);
	assert.equal(failures.filter(line => line.includes("Physical keys: foreground unavailable")).length, rows.length);
});
