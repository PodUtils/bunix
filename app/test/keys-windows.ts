// SPDX-License-Identifier: 0BSD
// Measure native input in a window, in full screen and under Keyboard Lock.
// Run with CHROME=msedge.exe and NODE_PATH_DIR on a Windows test machine.
// Windows accepts Ctrl+Alt+Del only from the physical keyboard.

import { execFile, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Bench } from "./case.ts";
import type { Page } from "./chrome.ts";
import { RealKeys } from "./real-keys.ts";

const KEYS = ["Esc", "F1", "F3", "F5", "F6", "F7", "F10", "F11", "F12", "Ctrl+W", "Ctrl+T", "Ctrl+N", "Ctrl+Shift+N", "Ctrl+R", "Ctrl+P", "Ctrl+J", "Ctrl+Tab", "Alt+Tab", "Alt+Esc", "Alt+F4", "Alt+Left", "Alt+Space", "Alt", "Win", "Win+D", "Win+R", "Win+Tab", "Ctrl+Esc", "Ctrl+Shift+Esc", "PrintScreen", "Menu", "Tab", "Ctrl+Alt+Enter", "Ctrl+Alt+End"];
const probeTitle = `bunix-keys-${process.pid}-probe`;
const PAGE = `<!doctype html><meta charset=utf-8><title>${probeTitle}</title><body tabindex=0 style="background:#246"><script>
window.got = [];
for (const t of ["keydown", "keyup"]) addEventListener(t, (e) => { got.push((t === "keydown" ? "+" : "-") + e.code + (e.repeat ? "*" : "")); e.preventDefault(); e.stopPropagation(); }, true);
addEventListener("blur", () => got.push("blur"));
document.addEventListener("fullscreenchange", () => got.push(document.fullscreenElement ? "full" : "window"));
onclick = async () => { if (!window.want) return; try { await document.documentElement.requestFullscreen(); if (want === "lock") { window.locked = "asked"; await navigator.keyboard.lock(); window.locked = "yes"; } } catch (e) { window.locked = String(e); } };
</script>`;
async function probe(): Promise<void> {
	const { chromium } = createRequire(join(process.env.NODE_PATH_DIR!, "x.js"))("playwright-core") as { chromium: { connectOverCDP(url: string): Promise<any> } };
	const server = createServer((_, res) => res.setHeader("content-type", "text/html").end(PAGE)).listen(0, "127.0.0.1");
	await new Promise((ok) => server.once("listening", ok));
	const url = `http://localhost:${(server.address() as { port: number }).port}/`;
	const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
	const soon = <T,>(p: Promise<T>, ms = 5000): Promise<T | null> => Promise.race([p.catch(() => null), sleep(ms).then(() => null)]);
	const pictures = process.env.PICTURES ?? "";
	if (pictures) mkdirSync(pictures, { recursive: true });

	const windows = new RealKeys();
	for (const mode of ["window", "full", "lock"] as const) {
		console.log(`\n== ${mode}`);
		const dir = mkdtempSync(join(process.env.TEST_WORK ?? tmpdir(), "keys-"));
		let browser: any = null, edge: ChildProcess | null = null, p: any = null, visits = 0;
		const close = async () => {
			await soon(browser?.close() ?? Promise.resolve());
			if (edge && edge.exitCode === null) {
				const gone = new Promise((ok) => edge!.once("exit", ok));
				edge.kill();
				await soon(gone);
			}
			await sleep(500);
		};
		const full = async () => {
			if (mode === "window") return;
			await p.evaluate(`want = ${JSON.stringify(mode)}`);
			await p.mouse.click(300, 300);
			await sleep(1200);
			console.log("  full screen:", await soon(p.evaluate("[!!document.fullscreenElement, window.locked]")));
		};
		const open = async () => {
			await close();
			const address = join(dir, "DevToolsActivePort");
			rmSync(address, { force: true });
			visits++;
			edge = spawn(process.env.CHROME!, [`--user-data-dir=${dir}`, "--remote-debugging-port=0", "--no-first-run", "--no-default-browser-check", "--start-maximized", url], { stdio: "ignore" });
			browser = null;
			for (const end = Date.now() + 35_000; !browser; ) {
				if (edge.exitCode !== null || Date.now() > end) throw new Error("Edge did not open the test profile");
				try {
					const [port, path] = readFileSync(address, "utf8").trim().split(/\r?\n/);
					if (port && path) browser = await soon(chromium.connectOverCDP(`ws://127.0.0.1:${port}${path}`));
				} catch (e) {
					if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
				}
				if (!browser) await sleep(200);
			}
			for (let i = 0; !(p = browser.contexts()[0].pages().find((x: any) => x.url() === url)) && i < 50; i++) await sleep(200);
			await p.waitForFunction("window.got");
			await focus();
			if (mode === "lock") console.log("  permission:", await soon(p.evaluate("navigator.permissions.query({ name: 'keyboard-lock' }).then((s) => s.state, (e) => String(e))")));
			await full();
			if (mode === "lock" && pictures) await windows.picture(join(pictures, `lock-${visits}.png`));
		};
		const state = () => soon<[string, boolean]>(p.evaluate("[got.join(' '), !!document.fullscreenElement]"));
		const focus = async () => {
			if (!(await windows.front(probeTitle)).startsWith(probeTitle)) throw new Error("The Edge test window is not in front");
		};
		const press = async (k: string, hold = 60) => {
			await focus();
			await soon(p.evaluate("(got.length = 0)"));
			const after = await windows.press(k, hold), r = await state();
			console.log(`${(hold > 60 ? `${k} ${hold} ms` : k).padEnd(15)} ${r ? `${r[1] ? "full  " : "window"} | ${r[0] || "(nothing)"}` : "the page is gone"} | ${after.startsWith(probeTitle) ? "Edge kept focus" : "focus moved"}`);
			return { r, after };
		};
		try {
			await open();
			for (const k of KEYS) {
				const { r, after } = await press(k);
				const alone = browser.contexts()[0]?.pages().length === 1;
				if (!r || !alone) await open();
				else {
					if (!after.startsWith(probeTitle)) await focus();
					if (mode !== "window" && !r[1]) {
						await full();
					}
				}
			}
			if (mode === "lock") {
				await press("Esc", 500);
				await press("Esc", 1000);
				if (!(await state())?.[1]) await full();
				await press("Esc", 2500);
				await full();
				// The last one: it can lock the machine.
				await press("Win+L");
			}
		} catch (e) {
			console.log("FAIL", (e as Error).message.split("\n")[0]);
			process.exitCode = 1;
		}
		await close();
		rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
	}
	windows.close();
	server.close();
}

// Press physical keys in the marked Edge window. Verify its input language
// before the first key and restore it even when a key fails.
const nativeLayout = String.raw`
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
public class LayoutInput {
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr w, StringBuilder s, int size);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr w, out uint owner);
    delegate bool Visit(IntPtr w, IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumWindows(Visit visit, IntPtr data);
    [DllImport("user32.dll")] static extern IntPtr GetKeyboardLayout(uint thread);
    [DllImport("user32.dll")] static extern int GetKeyboardLayoutList(int max, [Out] IntPtr[] list);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr LoadKeyboardLayout(string id, uint flags);
    [DllImport("user32.dll")] static extern bool UnloadKeyboardLayout(IntPtr layout);
    [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr w, uint msg, IntPtr flags, IntPtr data, uint opts, uint ms, out IntPtr result);
    [StructLayout(LayoutKind.Sequential)] struct KeyboardInput { public ushort vk, scan; public uint flags, time; public IntPtr extra; }
    [StructLayout(LayoutKind.Explicit, Size=40)] struct Input { [FieldOffset(0)] public uint type; [FieldOffset(8)] public KeyboardInput key; }
    [DllImport("user32.dll", SetLastError=true)] static extern uint SendInput(uint count, Input[] input, int size);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr w);
    static bool Marked(IntPtr w, string title) {
        var name = new StringBuilder(256);
        GetWindowText(w, name, name.Capacity);
        return name.ToString() == title || name.ToString().StartsWith(title + " ", StringComparison.Ordinal);
    }

    static IntPtr Focus(string title) {
        var owners = new HashSet<uint>();
        foreach (var edge in Process.GetProcessesByName("msedge")) using (edge) owners.Add((uint)edge.Id);
        bool found = false;
        for (int retry=0; retry<30; retry++) {
            IntPtr target = IntPtr.Zero;
            EnumWindows((w, data) => {
                uint owner;
                GetWindowThreadProcessId(w, out owner);
                if (!owners.Contains(owner) || !Marked(w, title)) return true;
                target = w;
                return false;
            }, IntPtr.Zero);
            if (target != IntPtr.Zero) {
                found = true;
                if (GetForegroundWindow() != target) SetForegroundWindow(target);
                if (GetForegroundWindow() == target) return target;
            }
            Thread.Sleep(100);
        }
        throw new Exception(found ? "Windows refused focus for the marked Edge window" : "The marked Edge window was not found");
    }

    static void Select(IntPtr w, uint thread, IntPtr layout) {
        IntPtr result;
        if (GetKeyboardLayout(thread) == layout) return;
        if (SendMessageTimeout(w, 0x50, IntPtr.Zero, layout, 2, 1000, out result) == IntPtr.Zero)
            throw new Exception("Edge did not answer the layout request");
        for (int i=0; i<20 && GetKeyboardLayout(thread)!=layout; i++) Thread.Sleep(50);
        if (GetKeyboardLayout(thread)!=layout) throw new Exception("Edge did not select the requested layout");
    }

    static void Key(int code, bool up) {
        var input = new Input[1];
        input[0].type = 1;
        input[0].key.scan = (ushort)(code & 255);
        input[0].key.flags = 8u | (code > 255 ? 1u : 0u) | (up ? 2u : 0u);
        if (SendInput(1, input, Marshal.SizeOf(typeof(Input))) != 1) throw new Exception("Windows refused the key");
        Thread.Sleep(45);
    }
    public static bool Run(string title, string[] ids, string[] sequences, int hold) {
        IntPtr w = Focus(title);
        uint owner;
        uint thread = GetWindowThreadProcessId(w, out owner);
        IntPtr old = GetKeyboardLayout(thread);
        var loaded = new IntPtr[GetKeyboardLayoutList(0, null)];
        GetKeyboardLayoutList(loaded.Length, loaded);
        var added = new HashSet<IntPtr>();
        try {
            for (int i=0; i<ids.Length; i++) {
                IntPtr current = GetKeyboardLayout(thread);
                bool chinese = ids[i] == "00000804";
                bool keep = chinese && (current.ToInt64() & 0xffff) == 0x0804;
                if (chinese && !keep && Environment.GetEnvironmentVariable("IMMERSIVE_PINYIN") == "1")
                    throw new Exception("The focused Edge window did not select the Chinese input language");
                IntPtr layout = keep ? current : LoadKeyboardLayout(ids[i], 0);
                if (layout == IntPtr.Zero) throw new Exception("Windows has no layout " + ids[i]);
                if (!keep && Array.IndexOf(loaded, layout)<0) added.Add(layout);
                Select(w, thread, layout);
                foreach (string stroke in sequences[i].Split(' ')) {
                    int[] codes = Array.ConvertAll(stroke.Split('+'), s => Convert.ToInt32(s, 16));
                    int down = 0;
                    try {
                        while (down<codes.Length) {
                            if (GetForegroundWindow()!=w || !Marked(w, title) || GetKeyboardLayout(thread)!=layout)
                                throw new Exception("Edge lost focus or the input layout changed before the key");
                            Key(codes[down], false);
                            down++;
                        }
                        Thread.Sleep(hold);
                    }
                    finally { while (down>0) Key(codes[--down], true); }
                    Thread.Sleep(160);
                }
            }
            Thread.Sleep(400);
            return GetForegroundWindow() == w;
        } finally {
            try { if (GetWindowThreadProcessId(w, out owner) == thread) Select(w, thread, old); }
            finally { foreach (IntPtr layout in added) UnloadKeyboardLayout(layout); }
        }
    }
}`;
/** Scan codes in each chord go down in order and come up in reverse. */
export async function pressLayout(title: string, layout: string, scans: string, hold = 0): Promise<void> {
	await pressLayoutSequence(title, [[layout, scans]], hold);
}
/** Switch layouts in one focused field. Restore the initial layout after the last key. */
export async function pressLayoutSequence(title: string, rows: readonly (readonly [string, string])[], hold = 0): Promise<boolean> {
	if (!Number.isInteger(hold) || hold < 0 || hold > 5000) throw new Error("Invalid key hold time");
	if (!/^bunix-layout-[0-9]+$/.test(title) || !rows.length) throw new Error("Invalid layout test");
	for (const [layout, scans] of rows) {
		if (!/^[0-9a-f]{8}$/.test(layout) || !/^[0-9a-f]{1,3}(?:[+ ][0-9a-f]{1,3})*$/.test(scans)) throw new Error("Invalid layout test row");
	}
	const ids = rows.map(([id]) => `'${id}'`).join(",");
	const strokes = rows.map(([, keys]) => `'${keys}'`).join(",");
	const command = `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
Add-Type @'
${nativeLayout}
'@
[LayoutInput]::Run('${title}',@(${ids}),@(${strokes}),${hold})
} catch {
    [Console]::Out.WriteLine("FAILED " + $_.Exception.GetBaseException().Message)
}`;
	const { stdout } = await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(command, "utf16le").toString("base64")], { timeout: 20_000, windowsHide: true });
	const state = stdout.trim();
	if (state.startsWith("FAILED ")) throw new Error(state.slice(7));
	if (state !== "True" && state !== "False") throw new Error("Windows did not report the foreground window");
	return state === "True";
}

// Keep the foreground browser between rows. Each chord gets a new tab.
async function reserved(chord?: string, onlyLayout?: string): Promise<void> {
	const { chromium } = createRequire(join(process.env.NODE_PATH_DIR!, "x.js"))("playwright-core") as typeof import("playwright-core");
	let trial = 0;
	const probes = [
		["Ctrl+W", "1d+11", ["ControlLeft", "KeyW"]], ["Alt+Tab", "38+0f", ["AltLeft", "Tab"]],
		["Alt+F4", "38+3e", ["AltLeft", "F4"]], ["Windows", "15b", ["MetaLeft"]],
		["Win+D", "15b+20", ["MetaLeft", "KeyD"]], ["Ctrl+Esc", "1d+01", ["ControlLeft", "Escape"]],
		["Ctrl+Shift+Esc", "1d+2a+01", ["ControlLeft", "ShiftLeft", "Escape"]],
		["Alt+Space", "38+39", ["AltLeft", "Space"]], ["Win+Space", "15b+39", ["MetaLeft", "Space"]],
		["Print Screen", "137", ["PrintScreen"]],
		["Win+L", "15b+26", ["MetaLeft", "KeyL"]],
	] as const;
	if (chord && !probes.some(([name]) => name === chord)) throw new Error("Unknown shortcut");
	if (onlyLayout && !["US", "German"].includes(onlyLayout)) throw new Error("Unknown Windows layout");
	console.log("Windows layout | Chord | Edge key events | Edge after the chord | Result");
	let bad = 0;
	let ctx: import("playwright-core").BrowserContext | undefined;
	try {
		for (const [name, scans, codes] of probes) {
			if (chord && chord !== name) continue;
			for (const [layout, label] of [["00000409", "US"], ["00000407", "German"]]) {
				if (onlyLayout && label !== onlyLayout) continue;
				// A standalone German trial can lock its own disposable session.
				if (name === "Win+L" && label === "German" && !onlyLayout) continue;
				const title = `bunix-layout-${process.pid}${String(++trial).padStart(3, "0")}`;
				const keys: string[] = [];
				let p: import("playwright-core").Page | undefined;
				try {
					if (!ctx) {
						ctx = await chromium.launchPersistentContext("", { executablePath: process.env.CHROME, headless: false });
						ctx.once("close", () => { ctx = undefined; });
					}
					p = await ctx.newPage();
					await p.route("http://localhost/input", r => r.fulfill({ contentType: "text/html", body: `<title>${title}</title><button>Start</button>` }));
					await p.goto("http://localhost/input");
					if (!await p.evaluate(() => navigator.userAgent.includes("Edg/"))) throw new Error("The test needs Edge");
					await (await ctx.newCDPSession(p)).send("Browser.setPermission", { origin: "http://localhost", permission: {name: "keyboard-lock"}, setting: "granted" });
					await p.exposeFunction("recordKey", (s: string) => keys.push(s));
					await p.evaluate(`for (const type of ["keydown", "keyup"]) addEventListener(type, e => {
						if (e.isTrusted && !e.repeat) recordKey((type === "keydown" ? "+" : "-") + e.code);
						e.preventDefault();
					}, true);
					document.querySelector("button").onclick = async () => {
						await document.documentElement.requestFullscreen();
						await navigator.keyboard.lock();
						document.body.dataset.locked = "yes";
					};`);
					await p.bringToFront();
					await p.click("button");
					await p.waitForFunction("document.body.dataset.locked === 'yes'");
					const focused = await pressLayoutSequence(title, [[layout!, "30"]]);
					const control = keys.join(" ");
					// Restoring the earlier layout can add a Ctrl release after B comes up.
					if (!focused || !["+KeyB -KeyB", "+KeyB -KeyB -ControlLeft"].includes(control))
						throw new Error("The marked Edge page did not receive both B events in focus");
					if (control.endsWith("-ControlLeft")) console.log(label + " layout control | " + control);
					keys.length = 0;
					const foreground = await pressLayoutSequence(title, [[layout!, scans]]);
					const state = await p.evaluate(() => [!!document.fullscreenElement, document.hasFocus()]).catch(() => null);
					const intact = foreground && state?.every(Boolean);
					const expected = [...codes.map(code => "+" + code), ...codes.toReversed().map(code => "-" + code)];
					const events = keys.join(" "), want = expected.join(" ");
					const result = events === want ? "delivered" : events === want + " -ControlLeft" ? "delivered with an extra Ctrl release" : "incomplete";
					console.log([label, name, keys.join(" ") || "(none)", JSON.stringify({ full: state?.[0], pageFocus: state?.[1], foreground }), intact ? result : result + ", focus or full screen changed"].join(" | "));
				} catch (e) {
					bad++;
					const err = e as Error & {stderr?: string};
					console.log([label, name, keys.join(" "), "trial failed", (err.stderr?.trim() || err.message).split("\n")[0]!.slice(0, 200)].join(" | "));
				} finally {
					await p?.close().catch(() => {});
				}
			}
		}
	} finally {
		await ctx?.close();
	}
	console.log("All | Ctrl+Alt+Del | physical secure attention is outside the input API | untested");
	if (bad) throw new Error(`${bad} native key trials did not complete`);
}

if (import.meta.main) {
	if (process.argv[2] === "--reserved") await reserved(process.argv[3] === "all" ? undefined : process.argv[3], process.argv[4]);
	else await probe();
}
/** GTK accepts a Unicode number between Ctrl+Shift+U and Enter. */
export async function enterGtkUnicode(title: string, text: string, layout = "00000409"): Promise<void> {
	const digits = ["0b", "02", "03", "04", "05", "06", "07", "08", "09", "0a", "1e", "30", "2e", "20", "12", "21"];
	const keys: string[] = [];
	for (const ch of text) {
		const hex = ch.codePointAt(0)!.toString(16);
		keys.push("1d+2a+16", ...Array.from(hex, digit => digits[Number.parseInt(digit, 16)]!), "1c");
	}
	await pressLayout(title, layout, keys.join(" "));
}
/** Keep non-ASCII text in result logs that accept ASCII only. */
export function logText(value: string | null): string {
	return JSON.stringify(value).replace(/[^ -~]/g, unit => "\\u" + unit.charCodeAt(0).toString(16).padStart(4, "0"));
}

type FieldPress = Pick<KeyboardEvent, "code" | "key">;
type TextSource = "layout" | "dead key" | "IME" | "Linux Compose";

/** The Linux Compose key is set in X. Other rows need the Windows text as a control. */
export function layoutControlIssue(source: TextSource, expected: string, field: string | null, commit: string, presses: readonly FieldPress[] = []): string {
	if (field === null) return "The Edge text field was not measured";
	if (source === "Linux Compose") {
		return presses.map(p => p.code).join(" ") === "ControlRight Quote KeyE" ? "" : "Edge did not receive the Linux Compose sequence";
	}
	if (source === "dead key") {
		if (presses.length !== 2 || presses[0]?.key !== "Dead" || presses[1]?.code !== "KeyE")
			return "Edge did not receive the dead key followed by E";
		// Windows can deliver both keys and leave the accent out of the field.
		if (field === "e") return "";
	}
	if (field !== expected) return "The Edge text field did not produce the expected text";
	if (source === "IME" && commit !== expected) return "The Windows input method did not commit the expected text";
	return "";
}
/** Compare Windows text input with the bytes saved by Linux. */
export async function runWindowsLayoutRows(
	x: Pick<Bench, "eq">, p: Page, surface: "terminal" | "desktop",
	capture: (guestLayout: string, send: () => Promise<void>, want: string) => Promise<string>,
	pasteText: (text: string, layout: string) => Promise<void>, switchInMenu: () => Promise<void>,
): Promise<void> {
	const title = `bunix-layout-${process.pid}`;
	const rows = [
		["Chinese (Simplified)", "00000804", "Pinyin ni then Space", "31 17 39", "你", "us", "IME"],
		["US", "00000409", "physical Y", "15", "y", "us", "layout"],
		["German", "00000407", "physical Y", "15", "z", "de", "layout"],
		["German", "00000407", "AltGr+Q", "138+10", "@", "de", "layout"],
		["German", "00000407", "acute then E", "0d 12", "é", "de", "dead key"],
		["US international", "00020409", "apostrophe then E", "28 12", "é", "us -variant intl", "dead key"],
		["US", "00000409", "Compose apostrophe E", "11d 28 12", "é", "us -option compose:rctrl", "Linux Compose"],
		["US to German to US", "switch", "physical Y three times in one field", "15", "yzy", "us", "layout"],
	] as const;
	await p.evaluate(() => {
		addEventListener("compositionend", e => {
			if (e.isTrusted && e.target === document.activeElement) document.body.dataset.committed = e.data;
		}, true);
	});
	const failures: string[] = [];
	const pinyinTrial = process.env.IMMERSIVE_PINYIN === "1" && !!process.send;
	const native = async (layout: string, scans: string, requestProfile = false) => {
		await p.evaluate(title => { document.title = title; }, title);
		await p.bringToFront();
		if (requestProfile) {
			const reply = once(process, "message", { signal: AbortSignal.timeout(30_000) });
			process.send!("pinyin-field-focused");
			if ((await reply)[0] !== "profile-requested") throw new Error("The Pinyin profile request failed");
		}
		const sequence = layout === "switch" ? ["00000409", "00000407", "00000409"] : [layout];
		if (!await pressLayoutSequence(title, sequence.map(id => [id, scans] as const))) throw new Error("Edge lost the foreground window during text input");
	};
	console.log(`Microsoft Edge ${await p.evaluate("navigator.userAgent.match(/Edg\\/([0-9.]+)/)?.[1]")}, Windows. Keyboard access granted for this trial.`);
	console.log("Surface | Windows layout | Keys | Expected | Edge text field | Field key presses | Field IME commit | Linux via Send text | Linux via physical keys | Guest input IME commit | Desktop Keyboard choice | Fallback Windows layout | Paste (Ctrl+V) | GTK Unicode entry | Result");
	for (const [name, layout, keys, scans, want, guestLayout, source] of rows) {
		if (pinyinTrial && source !== "IME") continue;
		let outcome = "PASS", got: string | null = null, paste: string | null = null;
		let fieldKeys: FieldPress[] = [], sent: string | null = null;
		let field: string | null = null, fieldCommit = "", unicode: string | null = null, menu: string | null = null;
		const measure = async (path: string, send: () => Promise<void>) => {
			try {
				x.eq(await p.evaluate("bunix.menu.immersive.allKeys"), true, "the keyboard is locked");
				await p.evaluate("delete document.body.dataset.committed");
				return await capture(guestLayout, send, want);
			} catch (e) {
				const err = e as Error & { stderr?: string };
				const reason = (err.stderr?.trim() || err.message).split("\n")[0]!.slice(0, 200);
				outcome = path + ": " + reason;
				failures.push(name + " / " + keys + ": " + outcome);
				return null;
			}
		};
		sent = await measure("Send text", async () => {
			await p.click("#hint button:last-child");
			try {
				await p.evaluate(() => {
					const box = document.querySelector<HTMLTextAreaElement>("#d-full textarea")!;
					const presses: FieldPress[] = [];
					box.onkeydown = e => {
						if (e.isTrusted && !e.repeat) presses.push({ code: e.code, key: e.key });
						box.dataset.presses = JSON.stringify(presses);
					};
					box.focus();
				});
				await native(layout, scans, pinyinTrial);
				field = await p.evaluate("document.querySelector('#d-full textarea').value");
				fieldKeys = await p.evaluate("JSON.parse(document.querySelector('#d-full textarea').dataset.presses || '[]')");
				fieldCommit = await p.evaluate("document.body.dataset.committed || ''");
				if (field) await p.click('#d-full button:text-is("Send text")');
			} finally {
				await p.evaluate("document.querySelector('#d-full').close(); bunix.desktop.focus()");
			}
		});
		if (sent !== null && sent !== field) {
			outcome = "Send text differs";
			failures.push(name + ": " + outcome);
		}
		got = await measure("Physical keys", () => native(layout, scans));
		if (outcome === "PASS" && got !== want) outcome = "Direct input differs";
		const commit: string | null = got === null ? null : await p.evaluate("document.body.dataset.committed || ''");
		const issue = layoutControlIssue(source, want, field, fieldCommit, fieldKeys);
		if (issue) outcome = outcome === "PASS" ? issue : outcome + " / " + issue;
		if (!await p.evaluate("bunix.menu.immersive.allKeys")) throw new Error(name + " / " + keys + ": keyboard lock ended");
		if (surface === "desktop" && layout === "switch") {
			menu = await measure("Desktop Keyboard choice", switchInMenu);
			if (menu !== want) failures.push("desktop Keyboard choice");
		}
		const fallbackLayout = layout === "switch" ? "00000409" : layout;
		if (outcome !== "PASS") {
			try {
				paste = await capture(guestLayout, () => pasteText(want, fallbackLayout), want);
			} catch (e) {
				outcome += ` / paste failed: ${(e as Error).message.split("\n")[0]}`;
			}
			if (paste !== want && surface === "desktop") {
				try {
					unicode = await capture(guestLayout, () => enterGtkUnicode(title, want, fallbackLayout), want);
				} catch (e) {
					outcome += ` / GTK entry failed: ${(e as Error).message.split("\n")[0]}`;
				}
			}
			const fallback = sent === want || menu === want || paste === want || unicode === want;
			if (!fallback || got === null || issue) failures.push(`${name} / ${keys}`);
			else outcome += " / fallback verified";
		}
		if (!await p.evaluate("bunix.menu.immersive.allKeys")) failures.push(`${name} / ${keys}: outside keyboard lock at end`);
		console.log([surface, name, keys, logText(want), logText(field), fieldKeys.map(k => k.code + "=" + logText(k.key)).join(" "), ...[fieldCommit, sent, got, commit, menu].map(logText), fallbackLayout, logText(paste), logText(unicode), outcome].join(" | "));
	}
	x.eq(failures, [], "layout rows without a measured direct result and a working input path");
}
