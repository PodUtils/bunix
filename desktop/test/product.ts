// SPDX-License-Identifier: 0BSD
// The desktop of an image with the desktop feature, used as a person uses it:
// start, menu, keyboard layouts, clipboard, files, sound, size, settings, a
// crash of X, a lost GL context, stop. Each check can fail alone; the others
// go on.
//
//   node desktop/test/product.ts [NAME...]      only these checks
//
// Environment: see desk.ts. SHOT: a directory for a picture after each check.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Desk, sleep } from "./desk.ts";

const SCRIPT = "/usr/lib/podos/web-desktop", AGENT = "/usr/lib/podos/web-desktop-agent";
const only = new Set(process.argv.slice(2));
const d = new Desk({ name: "product", memMiB: Number(process.env.MEM ?? 1024), query: process.env.QUERY, size: { width: 1280, height: 700 }, paint: "webgl2" });
const sha = (s: string | Uint8Array) => createHash("sha256").update(s).digest("hex");
const user = (cmd: string) => d.sh(`export XDG_RUNTIME_DIR=/run/user/1000 DISPLAY=:0; ${cmd}`, "user");
const agentUp = () => d.until("the agent", () => d.eval("lab.view.agent.up"), 60_000);
/** The part of the screen that has another colour than the desktop itself, 0 to 1. */
const covered = (r: string) => d.eval<number>(`(() => { if (!lab.view.screen) return 0; const p = lab.pixels(${r}), s = lab.view.screen, w = lab.pixels({ x: s.width - 4, y: 4, width: 1, height: 1 })[0]; return p.filter((c) => c !== w).length / p.length; })()`);
const MENU = "{ x: 10, y: lab.view.screen.height - 330, width: 100, height: 200 }";

let failed = 0, passed = 0;
async function check(name: string, fn: () => Promise<unknown>): Promise<void> {
	if (only.size && !only.has(name)) return;
	const t = Date.now();
	try {
		const note = await fn();
		passed++;
		console.log(`ok   ${name} (${((Date.now() - t) / 1000).toFixed(1)} s)${note ? `: ${note}` : ""}`);
	} catch (e) {
		failed++;
		console.log(`FAIL ${name}: ${(e as Error).message.slice(0, 1500)}`);
	}
	if (process.env.SHOT) await d.shot(`${process.env.SHOT}/${name}.png`).catch(() => {});
}

async function startDesktop(): Promise<number> {
	const r = await d.eval<{ out: string; ms: number }>(`(async () => { const t = performance.now(), out = await lab.sh("${SCRIPT} start; echo rc=$?"); return { out, ms: performance.now() - t }; })()`);
	assert.match(r.out, /rc=0/, r.out);
	await agentUp();
	// As part.ts does when the desktop is ready.
	await d.eval("(lab.view.box.focus(), 0)");
	return Math.round(r.ms);
}

async function clickStart(): Promise<void> {
	const h = await d.eval<number>("lab.view.screen.height");
	await d.page.mouse.click(35, h - 16);
	await d.until("the start menu", async () => await covered(MENU) > 0.5, 15_000);
	await d.page.keyboard.press("Escape");
	await d.until("the menu goes", async () => await covered(MENU) < 0.05, 15_000);
}

/** Put a program of this directory into /tmp of the guest. */
const program = (name: string) => d.sh(`echo ${readFileSync(new URL(name, import.meta.url)).toString("base64")} | base64 -d >/tmp/${name}; chmod 644 /tmp/${name}`);

/** The text of the editor, through the clipboard of the page. */
async function copyAll(want: (s: string) => boolean, times = 24): Promise<string> {
	await d.eval("navigator.clipboard.writeText('nothing yet')");
	let got = "";
	for (let i = 0; i < times; i++) {
		await d.page.keyboard.press("Control+a");
		await d.page.keyboard.press("Control+c");
		await sleep(400);
		if (want(got = await d.eval<string>("navigator.clipboard.readText()"))) return got;
	}
	return got;
}

async function freshEditor(): Promise<void> {
	await user("pkill l3afpad; true");
	await d.sh(`${SCRIPT} run -- l3afpad`);
	await d.until("the window of the editor", async () => await covered("{ x: 200, y: 100, width: 300, height: 200 }") > 0.9 || await covered("{ x: 20, y: 20, width: 300, height: 200 }") > 0.9, 90_000);
	await d.eval("lab.calm(700, 0.3)");
}

try {
	await d.start();
	await d.allowClipboard();
	await d.boot();
	await d.sh("systemctl is-system-running --wait");
	await d.overlay();
	console.log(`desktop start: ${await startDesktop()} ms`);
	await d.eval("lab.calm(1000, 0.3)");

	await check("clipboard-choice", async () => {
		await d.eval(`navigator.clipboard.writeText("original PC text")`);
		await d.page.mouse.click(350, 220);
		const result = await d.eval<number>(`(() => {
			const v = lab.view, data = new TextEncoder().encode("guest selection");
			let offered = 0;
			v.addEventListener("copied", e => { offered = e.detail; }, { once: true });
			const f = new Uint8Array(9 + data.length);
			new DataView(f.buffer).setUint32(0, 5 + data.length, true);
			f[4] = "c".charCodeAt(0);
			f.set(data, 9);
			v.agent.receive(f);
			return offered;
		})()`);
		assert.equal(result, "guest selection".length);
		assert.equal(await d.eval("navigator.clipboard.readText()"), "original PC text");
		await d.eval("(lab.view.agent.acceptCopy(), 0)");
		await d.until("the accepted copy", () => d.eval(`navigator.clipboard.readText().then(s => s === "guest selection")`));
	});
	await check("release-port", async () => {
		await d.eval(`(() => {
			const box = document.createElement("div");
			document.body.append(box);
			const v = new lab.view.constructor(box, { painter: "2d" });
			const attach = () => {
				const c = new MessageChannel(), got = [];
				c.port2.onmessage = ({data:m}) => {
					got.push(m);
					if (m.t === "hello") c.port2.postMessage({t:"hello",version:m.version,can:["input"]});
					if (m.t === "bye") c.port2.close();
				};
				v.connect(c.port1);
				return got;
			};
			window.ports = {box,v,attach,one:attach()};
			box.focus();
			return true;
		})()`);
		await d.until("first port joined", () => d.eval(`ports.one.some(m => m.t === "agent")`));
		await d.page.keyboard.down("Shift");
		await d.until("the held key reaches the first port", () => d.eval(`ports.one.some(m => m.t === "key" && m.code === 42 && m.down)`));
		await d.eval("(ports.two = ports.attach(), 0)");
		await d.until("first port closed", () => d.eval(`ports.one.at(-1)?.t === "bye"`));
		await d.page.keyboard.up("Shift");
		await d.until("second port joined", () => d.eval(`ports.two.some(m => m.t === "agent")`));
		await d.page.keyboard.down("Control");
		await d.eval("(ports.v.close(), 0)");
		await d.until("second port closed", () => d.eval(`ports.two.at(-1)?.t === "bye"`));
		await d.page.keyboard.up("Control");
		for (const port of ["one", "two"]) assert.deepEqual(await d.eval(`ports.${port}.slice(-2).map(m => m.t)`), ["release", "bye"]);
		await d.eval("(ports.box.remove(), delete window.ports, lab.view.box.focus(), 0)");
	});
	await check("units", async () => {
		assert.equal((await d.sh(`${SCRIPT} status`)).trim(), "active");
		assert.equal((await user("systemctl --user --failed --no-legend")).trim(), "");
		assert.equal((await user("systemctl --user is-active web-desktop.target graphical-session.target web-desktop-x web-desktop-wm web-desktop-agent")).trim(), "active\n".repeat(5).trim());
	});
	await check("environment", async () => {
		// Programs of the desktop get the settings of the unit of X.
		await d.sh(`${SCRIPT} run -- sh -c 'env >/tmp/env'`);
		const env = await d.until("the environment", async () => { const e = await d.sh("cat /tmp/env"); return e.includes("DISPLAY=") ? e : ""; }, 10_000);
		assert.ok(!env.includes("GDK_CORE_DEVICE_EVENTS"), "GTK programs use XInput 2");
		for (const v of ["DISPLAY=:0", "XDG_SESSION_TYPE=x11"]) assert.ok(env.includes(`${v}\n`), `${v} is not in ${env}`);
	});
	await check("menu", clickStart);
	await check("menu-after-restart", async () => {
		// The pointer of the user does not move between the two starts.
		const h = await d.eval<number>("lab.view.screen.height");
		await d.page.mouse.move(35, h - 16);
		assert.match(await d.sh(`${SCRIPT} stop; echo rc=$?`), /rc=0/);
		await startDesktop();
		await d.eval("lab.calm(1000, 0.3)");
		await clickStart();
	});
	await check("typing", async () => {
		await freshEditor();
		// The driver types an H without Shift; a person cannot.
		for (const c of "Hello, Linux 123") await d.page.keyboard.press(/[A-Z]/.test(c) ? `Shift+Key${c}` : c === " " ? "Space" : c);
		assert.equal(await copyAll((s) => s === "Hello, Linux 123"), "Hello, Linux 123");
	});
	await check("order-of-input", async () => {
		// Clicks and letters without any pause: a window gets each one, in the order and at the place of the page.
		const program = readFileSync(`${process.env.OUT}/evshow`).toString("base64");
		for (let i = 0; i < program.length; i += 60_000) await d.sh(`echo ${program.slice(i, i + 60_000)} | base64 -d >>/tmp/evshow`);
		await d.sh("pkill l3afpad; true"); // The window must be at the top left.
		await d.sh(`printf '#!/bin/sh\\nexec /tmp/evshow >/tmp/events\\n' >/tmp/show; chmod 755 /tmp/show /tmp/evshow; ${SCRIPT} run -- /tmp/show`);
		// icesh waits for ever for this window, which says nothing about itself.
		await d.until("the program", async () => (await d.sh("pgrep -c evshow")).startsWith("1"), 20_000);
		await d.eval("lab.calm(1000, 0.3)");
		const keys = { KeyA: 38, KeyB: 56, KeyC: 54, KeyD: 40 }, want: string[] = [];
		await d.sh("chmod 666 /tmp/events; : >/tmp/events; systemd-run --quiet --unit=hog sh -c 'while :; do :; done'");
		for (let i = 0; i < 40; i++) {
			const y = 34 + ((i * 5) % 14) * 19, [name, code] = Object.entries(keys)[i % 4]!;
			await d.page.mouse.click(300, y + 32);
			for (let n = 0; n < 2; n++) await d.page.keyboard.press(name);
			want.push(`button 1 ${y}`, `button up 1 ${y}`, `key ${code} ${y}`, `key up ${code} ${y}`, `key ${code} ${y}`, `key up ${code} ${y}`);
		}
		await d.until("the last event", async () => Number((await d.sh("grep -a -c . /tmp/events")).split("\n")[0]) >= want.length, 20_000).catch(() => {});
		await d.sh("systemctl stop hog");
		const got = (await d.sh("cat /tmp/events")).replaceAll("\0", "").trim().split("\n").map((l) => l.replace(/^\d+ (.*) at \d+ (\d+)$/, "$1 $2"));
		assert.deepEqual(got, want);
		// A stalled window manager can take longer than three seconds to acknowledge a click.
		const later = () => d.sh(`tail -n +${want.length + 1} /tmp/events`);
		await d.eval(`(() => {
			const send = MessagePort.prototype.postMessage;
			window.sentLetter = false;
			MessagePort.prototype.postMessage = function (msg, ...rest) {
				if (msg?.t === "key" && msg.code === 30 && msg.down) window.sentLetter = true;
				return send.call(this, msg, ...rest);
			};
			window.stopWatchingKeys = () => { MessagePort.prototype.postMessage = send; };
		})()`);
		await d.sh("pkill -STOP -x icewm");
		try {
			await d.page.mouse.click(300, 120);
			await d.page.keyboard.press("KeyA");
			// A sign for the end of the preceding key batch can also be outstanding.
			await sleep(6500);
			assert.equal(await d.eval("window.sentLetter"), false, "the page must hold the letter until the window manager answers");
			assert.doesNotMatch(await later(), / key (up )?38 at /);
		} finally {
			await d.eval("window.stopWatchingKeys()");
			await d.sh("pkill -CONT -x icewm");
		}
		const events = await d.until("the delayed letter", async () => {
			const s = await later();
			return s.includes("key up 38") && s;
		});
		assert.deepEqual(events.trim().split("\n").map((l) => l.replace(/^\d+ (.*) at \d+ (\d+)$/, "$1 $2")),
			["button 1 88", "button up 1 88", "key 38 88", "key up 38 88"]);
		await d.sh("pkill evshow");
		return `${want.length} events and a delayed acknowledgement`;
	});
	// The speed of a fast person, and as fast as the browser can send it, while a program takes the CPU: each letter is where the click was.
	for (const [name, wait, between] of [["click-then-type", 100, 60], ["click-then-type-fast", 0, 0]] as const) await check(name, async () => {
		const lines = 14, want: string[] = Array(lines).fill("");
		await freshEditor();
		for (let i = 0; i < lines; i++) await d.page.keyboard.press("Enter");
		await d.eval("lab.calm(700, 0.3)");
		await d.sh("systemd-run --quiet --unit=hog sh -c 'while :; do :; done'");
		for (let i = 0; i < 30; i++) {
			const at = (i * 5) % lines, c = "abcdefghij"[i % 10]!;
			await d.page.mouse.click(400, 66 + at * 19);
			await sleep(wait);
			for (let n = 0; n < 2; n++) {
				await d.page.keyboard.press(c);
				await sleep(between);
			}
			want[at] += c + c;
		}
		await d.sh("systemctl stop hog");
		await d.eval("lab.calm(700, 0.3)");
		const text = `${want.join("\n")}\n`, got = await copyAll((s) => s === text);
		assert.equal(got.replaceAll("\n", "|"), text.replaceAll("\n", "|"));
	});
	// GTK takes a pointer with absolute places for a touch screen, if its name does not say what it is: then a click waits.
	await check("pointer-is-a-mouse", async () => {
		assert.match(await user("xinput list --name-only"), /^web pointer$/m);
		assert.equal((await user(`python3 -c '
import gi
gi.require_version("Gdk", "3.0")
from gi.repository import Gdk
print(*sorted({d.get_source().value_nick for d in Gdk.Display.get_default().get_default_seat().get_slaves(Gdk.SeatCapabilities.ALL_POINTING)}))'`)).trim(), "mouse");
	});
	// The editor asks for the text of the middle button in each click. The agent must hear it, or a letter can overtake the click (guest/clip.c).
	await check("empty-selection", async () => {
		const owner = async () => (await user(`python3 -c '
import ctypes
x = ctypes.CDLL("libX11.so.6")
x.XOpenDisplay.restype = ctypes.c_void_p
x.XGetSelectionOwner.argtypes, x.XGetSelectionOwner.restype = [ctypes.c_void_p, ctypes.c_ulong], ctypes.c_ulong
print(x.XGetSelectionOwner(x.XOpenDisplay(None), 1))'`)).trim();
		await d.sh("pkill l3afpad; true");
		const agent = await d.until("an owner", async () => { const o = await owner(); return o !== "0" && o; }, 20_000);
		await freshEditor();
		await d.page.keyboard.type("middle");
		await d.page.keyboard.press("Shift+Home");
		await d.until("the selection of the editor", async () => ![agent, "0"].includes(await owner()), 20_000);
		await d.sh("pkill l3afpad; true");
		await d.until("the agent has it again", async () => await owner() === agent, 20_000);
	});
	// A GTK program tells what it gets from a finger, a pen and the wheel.
	await check("touch-pen-wheel", async () => {
		await d.sh("pkill l3afpad; true"); // The window must be at the top left.
		await program("in.py");
		await d.sh(`${SCRIPT} run -- python3 /tmp/in.py`);
		const cdp = await (d.page as unknown as { context(): { newCDPSession(p: unknown): Promise<{ send(m: string, a: object): Promise<void> }> } }).context().newCDPSession(d.page);
		const finger = async (...ys: number[]) => {
			for (const [i, y] of ys.entries()) await cdp.send("Input.dispatchTouchEvent", { type: i ? "touchMove" : "touchStart", touchPoints: [{ x: 200, y, id: 0 }] });
			await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
		};
		const pen = async (type: string, x: number, force: number) => {
			await cdp.send("Input.dispatchMouseEvent", { type, x, y: 200, force, buttons: force ? 1 : 0, button: type === "mouseMoved" ? "none" : "left", pointerType: "pen", clickCount: 1 });
			await sleep(30);
		};
		const takes = (kind: string) => d.until(`a device for ${kind}`, () => d.eval(`lab.view.agent.takes("${kind}")`), 10_000);
		const lines = async (what: RegExp) => (await d.sh("cat /tmp/in")).replaceAll("\0", "").split("\n").filter((l) => what.test(l)).map((l) => l.split(" "));
		try {
			await d.until("the program", async () => /in.py/.test(await d.sh("pgrep -af in.py; ls /tmp/in")), 20_000);
			await sleep(2000);
			await d.eval("lab.calm(1000, 0.3)");
			await finger(200);
			await takes("touch");
			await sleep(700);
			await finger(200, 210, 220, 230);
			await d.until("the end of the touch", async () => (await lines(/^touch-end/)).length === 1, 10_000);
			assert.deepEqual([(await lines(/^touch-begin touchscreen/)).length, (await lines(/^touch-update touchscreen/)).length], [1, 3]);
			await pen("mouseMoved", 200, 0);
			await takes("pen");
			// X makes a device for the tip when it first comes near.
			let x = 200;
			await d.until("the tip", async () => {
				await pen("mouseMoved", x++, 0);
				return (await user("xinput list --name-only")).includes("web pen Pen");
			}, 20_000, 200);
			await sleep(500);
			await pen("mousePressed", 310, 0.25);
			await pen("mouseMoved", 320, 0.5);
			await pen("mouseMoved", 330, 0.75);
			await pen("mouseReleased", 330, 0);
			await d.until("the end of the line", async () => (await lines(/^button-release pen/)).length === 1, 10_000);
			const pressed = (await lines(/^motion-notify pen/)).map((l) => Number(l[4]));
			for (const v of [0.5, 0.75]) assert.ok(pressed.some((p) => Math.abs(p - v) < 0.02), `the pressure ${v} is not in ${pressed}`);
			// The bits 11 and 12 of the wheels of the tablet: this kernel has small steps.
			const small = (Number.parseInt((await d.sh("grep -A9 'kwinput tablet' /proc/bus/input/devices | sed -n 's/^B: REL=//p'")).trim(), 16) & 0x1800) !== 0;
			await d.page.mouse.move(300, 200);
			await d.page.mouse.wheel(0, 100);
			await sleep(300);
			await d.sh(": >/tmp/in");
			for (let i = 0; i < 40; i++) await d.page.mouse.wheel(0, 10);
			await sleep(700);
			const turns = (await lines(/^scroll/)).map((l) => Number(l[3])), sum = turns.reduce((a, b) => a + b, 0);
			assert.ok(sum > 3.3 && sum < 4.1, `400 pixels are 4 clicks, and not ${sum}: ${turns}`);
			assert.equal(turns.some((v) => v > 0 && v < 0.9), small, `small steps: ${turns}`);
			return `pressure ${pressed.filter((p) => p).join(" ")}, ${small ? "small steps" : "whole clicks"} of the wheel`;
		} finally {
			await d.sh("pkill -f /tmp/in.py; true");
		}
	});
	// A program with OpenGL finds GLX, and the page shows what it drew.
	await check("opengl", async () => {
		await program("gl.py");
		await d.sh(`${SCRIPT} run -- sh -c 'exec python3 /tmp/gl.py >/tmp/gl 2>&1'`);
		try {
			const said = await d.until("the OpenGL program", () => d.sh("cat /tmp/gl 2>/dev/null || true"), 60_000);
			assert.match(said, /major=[34]/, said);
			await d.until("its red picture", () => d.eval("lab.pixels({ x: 0, y: 0, width: lab.view.screen.width, height: 300 }).filter((c) => (c & 0xffffff) === 0x0000ff || (c & 0xffffff) === 0xff0000).length > 40000"), 20_000);
			for (const e of ["GLX", "DRI2", "DRI3"]) assert.match(await d.sh("cat /home/user/.local/share/xorg/Xorg.0.log"), new RegExp(`Initializing extension ${e}\\b`));
			return said.trim().split("\n")[0];
		} finally {
			await d.sh("pkill -f /tmp/gl.py; true");
		}
	});
	await check("german-layout", async () => {
		await freshEditor();
		await d.eval(`lab.view.agent.layout("de")`);
		await d.until("the layout", async () => /layout:\s+de/.test(await user("setxkbmap -query")), 20_000);
		for (const k of ["KeyY", "KeyZ", "Semicolon", "Quote", "BracketLeft", "Minus"]) await d.page.keyboard.press(k);
		await d.page.keyboard.down("AltRight");
		await d.page.keyboard.press("KeyQ");
		await d.page.keyboard.press("KeyE");
		await d.page.keyboard.up("AltRight");
		const got = await copyAll((s) => s === "zyöäüß@€");
		await d.eval(`lab.view.agent.layout("us")`);
		assert.equal(got, "zyöäüß@€");
	});
	await check("paste", async () => {
		await freshEditor();
		const text = "Grüße aus Windows: ä € 漢字 😀\nsecond line\n";
		await d.eval(`navigator.clipboard.writeText(${JSON.stringify(text)})`);
		await d.page.keyboard.press("Control+v");
		await sleep(800);
		assert.equal(await copyAll((s) => s === text), text);
	});
	await check("paste-long", async () => {
		// More than one X property holds: it goes in parts, both ways. A slow PC has the editor busy with it for half a minute.
		await freshEditor();
		const text = Array.from({ length: 14_000 }, (_, i) => `line ${i} of a long text äöü`).join("\n");
		await d.eval(`navigator.clipboard.writeText(${JSON.stringify(text)})`);
		const t0 = Date.now();
		await d.page.keyboard.press("Control+v");
		await sleep(1000);
		await d.eval("lab.calm(1500, 0.3)");
		const pasted = Date.now() - t0;
		const got = await copyAll((s) => s.length >= text.length, 200);
		assert.equal(got.length, text.length);
		assert.equal(sha(got), sha(text));
		return `${Buffer.byteLength(text)} bytes, the editor was busy for ${pasted - 2500} ms with the paste, copy after ${Date.now() - t0 - pasted} ms`;
	});
	await check("upload", async () => {
		await user("rm -rf ~/Downloads; ln -sf /etc/hostname /tmp/other");
		const send = (name: string, seed: number, n: number) => d.eval<{ path: string; sum: string }>(`(async () => {
			const b = new Uint8Array(${n}); for (let i = 0, x = ${seed}; i < b.length; i++) { x = (x * 1103515245 + 12345) >>> 0; b[i] = x >>> 16; }
			const path = await lab.view.agent.upload(new File([b], ${JSON.stringify(name)}));
			return { path, sum: [...new Uint8Array(await crypto.subtle.digest("SHA-256", b))].map((v) => v.toString(16).padStart(2, "0")).join("") }; })()`);
		const a = await send("photo ä.bin", 1, 3_000_000), b = await send("photo ä.bin", 2, 70_000), c = await send("../../etc/x", 3, 10);
		assert.deepEqual([a.path, b.path], ["/home/user/Downloads/photo ä.bin", "/home/user/Downloads/photo ä (2).bin"]);
		assert.ok(c.path.startsWith("/home/user/Downloads/"), c.path);
		for (const f of [a, b, c]) assert.equal((await user(`sha256sum < "${f.path}"`)).slice(0, 64), f.sum, f.path);
		assert.equal((await user("ls -A ~/Downloads | grep -c part")).trim().split("\n")[0], "0", "no part of a file stays");
	});
	await check("upload-refused", async () => {
		await user("chmod 555 ~/Downloads");
		const r = await d.eval<string>(`lab.view.agent.upload(new File(["x"], "no.txt")).then((p) => "made " + p, (e) => "refused: " + e.message)`);
		await user("chmod 755 ~/Downloads");
		assert.match(r, /^refused: .*denied/i);
		return r;
	});
	await check("download", async () => {
		await user("head -c 2000000 /dev/urandom > /tmp/out.bin");
		type Download = { suggestedFilename(): string; path(): Promise<string> };
		const page = d.page as unknown as { waitForEvent(e: "download", o: object): Promise<Download> }, came = page.waitForEvent("download", { timeout: 20_000 });
		came.catch(() => {});
		await d.eval(`(window.offered = [], lab.view.addEventListener("file", (e) => offered.push(e.detail)), 0)`);
		const said = await user(`${AGENT} send /tmp/out.bin; echo rc=$?`);
		assert.deepEqual(await d.eval("offered.map((f) => [f.name, f.size])"), [["out.bin", 2_000_000]], "the user is asked");
		await d.eval("(offered[0].save(), 0)");
		const file = await came;
		assert.match(said, /rc=0/);
		assert.equal(file.suggestedFilename(), "out.bin");
		assert.equal(sha(readFileSync(await file.path())), (await user("sha256sum < /tmp/out.bin")).slice(0, 64));
		assert.match(await user(`${AGENT} send /etc; echo rc=$?`), /rc=1/, "a directory is not a file");
	});
	await check("agent-does-not-block", async () => {
		// Programs that open the socket of the agent and say nothing, and one that sends rubbish. They stay for 25 seconds.
		const said = await user(`cat > /tmp/peer.py <<'P'
import socket, sys, time
s = socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET); s.connect("/run/user/1000/web-desktop.sock")
if sys.argv[1] == "junk": s.send(b"x" * 900)
open("/tmp/peer." + sys.argv[1], "w").close()
time.sleep(25)
P
rm -f /tmp/peer.quiet /tmp/peer.junk; for w in quiet junk; do setsid python3 /tmp/peer.py $w </dev/null >/dev/null 2>/tmp/peer.err & done
i=0; while [ ! -e /tmp/peer.quiet ] || [ ! -e /tmp/peer.junk ]; do i=$((i+1)); [ $i -lt 100 ] || { cat /tmp/peer.err; exit 1; }; sleep 0.1; done`);
		assert.equal(said, "", "both programs are there");
		await d.eval(`navigator.clipboard.writeText("still here")`);
		const ok = await d.eval<boolean>(`Promise.race([lab.view.agent.setClipboard("still here"), new Promise((r) => setTimeout(() => r(false), 6000))])`);
		assert.equal(ok, true, "the clipboard answers while a program holds the socket");
		const t = Date.now();
		assert.match(await user(`${AGENT} volume 55`), /^55/);
		assert.ok(Date.now() - t < 4000, `a program that says nothing held all others for ${Date.now() - t} ms`);
		await user(`${AGENT} volume 100; pkill -f /tmp/peer.py; true`);
	});
	await check("sound", async () => {
		const frames = () => d.eval<number>("lab.view.speaker.frames"), before = await frames();
		assert.match(await user("aplay -q /usr/share/sounds/alsa/Front_Center.wav; echo rc=$?"), /rc=0/);
		await d.until("the sound on the page", async () => await frames() > before + 20_000, 10_000);
	});
	await check("size", async () => {
		for (const [w, h] of [[1000, 640], [1600, 900], [1280, 700]] as const) {
			await d.page.setViewportSize({ width: w, height: h });
			await d.until(`${w}x${h}`, async () => d.eval(`lab.view.screen?.width === ${w} && lab.view.screen?.height === ${h}`), 20_000);
			// The panel is at the bottom again, over the full width.
			await d.until("the panel", async () => await covered("{ x: lab.view.screen.width >> 1, y: lab.view.screen.height - 20, width: 200, height: 10 }") > 0.9, 20_000);
		}
	});
	await check("settings", async () => {
		await d.eval(`(window.asked = new Promise((ok) => lab.view.addEventListener("settings", () => ok(true), { once: true })), 0)`);
		assert.match(await user(`${AGENT} settings; echo rc=$?`), /rc=0/);
		assert.equal(await d.eval("Promise.race([window.asked, new Promise((r) => setTimeout(() => r(false), 5000))])"), true);
	});
	await check("choices-of-the-user", async () => {
		const set = "/usr/lib/podos/web-desktop-set", conf = (text: string) => user(`mkdir -p ~/.config/bunix; printf '${text}' >~/.config/bunix/look.conf; ${set} again`);
		assert.equal((await user(`${AGENT} volume 40; ${AGENT} volume`)).trim(), "40\n40");
		assert.equal(await d.eval("lab.view.speaker.volume"), 40);
		assert.match(await user(`${AGENT} volume 400; echo rc=$?`), /^40\nrc=1/);
		await user(`${AGENT} volume 100`);
		const now = async () => (await user("xrdb -query | grep -i xft.dpi; setxkbmap -query | grep -E 'layout|variant'")).replaceAll(/\s+/g, " ").trim();
		assert.equal(await conf("size 125\\nkeyboard ch fr\\n"), "");
		assert.equal(await now(), "Xft.dpi: 120 layout: ch variant: fr");
		await d.eval(`lab.view.agent.layout("de")`);
		await sleep(1500);
		assert.equal(await now(), "Xft.dpi: 120 layout: ch variant: fr", "the page does not change the choice of the user");
		assert.equal(await conf("size x; rm\\nkeyboard auto\\n"), "");
		assert.equal(await now(), "Xft.dpi: 96 layout: de");
		await d.eval(`lab.view.agent.layout("us")`);
		await user("rm ~/.config/bunix/look.conf");
	});
	await check("lost-gl", async () => {
		const grab = () => d.eval<string>(`(async () => { await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); const c = lab.view.painter.canvas, o = new OffscreenCanvas(c.width, c.height), x = o.getContext("2d"); x.drawImage(c, 0, 0); const p = x.getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < p.length; i += 4) if (p[i] || p[i + 1] || p[i + 2]) n++; return lab.view.painter.kind + " " + (n / (p.length / 4)).toFixed(2); })()`);
		assert.equal(await d.eval("lab.view.painter.kind"), "webgl2");
		await d.eval(`(lab.view.painter.canvas.getContext("webgl2").getExtension("WEBGL_lose_context").loseContext(), 0)`);
		await sleep(500);
		// Nothing moves in the guest: the picture must come from the page alone.
		const png = Buffer.from(await d.page.screenshot({}));
		assert.ok(png.length > 6000, `the page is empty after the loss: ${png.length} bytes`);
		return `${await grab()}, ${png.length} bytes of picture`;
	});
	await check("crash-of-x", async () => {
		await d.sh("pkill -KILL Xorg");
		await d.until("the end of the session", async () => /inactive|failed/.test(await d.sh(`${SCRIPT} status`)), 20_000);
		await sleep(1500);
		assert.equal((await user("pgrep -c icewm")).trim().split("\n")[0], "0", "a window manager without a screen");
		await startDesktop();
		await d.eval("lab.calm(1000, 0.3)");
		assert.equal((await user("pgrep -xc icewm")).trim(), "1");
		await clickStart();
	});
	await check("stop", async () => {
		assert.match(await d.sh(`${SCRIPT} stop; echo rc=$?`), /rc=0/);
		await sleep(2000);
		assert.equal((await d.sh("pgrep -a 'Xorg|icewm|l3afpad|web-desktop-age'")).replace(/\s*\[exit 1\]\s*/, ""), "", "programs stay after the stop");
		assert.equal((await d.sh(`${SCRIPT} status`)).trim().split("\n")[0], "inactive");
	});
	console.log(`${passed} passed, ${failed} failed`);
	process.exitCode = failed ? 1 : 0;
} catch (e) {
	console.log("FAIL:", e);
	await d.shot(`${process.env.WORK}/product-fail.png`).catch(() => {});
	process.exitCode = 1;
} finally {
	await d.close();
}
