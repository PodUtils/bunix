// SPDX-License-Identifier: 0BSD
// What the user does comes to the right program in its order: keys, clicks,
// a finger, a pen, the wheel, also when Linux is busy or a program hangs.
//
//   node desktop/test/input.ts [NAME...]      only these checks
//
// Environment: see desk.ts. SHOT: a directory for a picture after each check.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { check, copyAll, d, freshEditor, main, program, SCRIPT, user } from "./checks.ts";
import { sleep } from "./desk.ts";

await main(async () => {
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
		/** Fingers side by side, each one down its own way. */
		const fingers = async (n: number, ...ys: number[]) => {
			const at = (y: number) => Array.from({ length: n }, (_, id) => ({ x: 200 + 100 * id, y, id }));
			for (const [i, y] of ys.entries()) await cdp.send("Input.dispatchTouchEvent", { type: i ? "touchMove" : "touchStart", touchPoints: at(y) });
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
			await fingers(1, 200);
			await takes("touch");
			await sleep(700);
			await fingers(1, 200, 210, 220, 230);
			await d.until("the end of the touch", async () => (await lines(/^touch-end/)).length === 1, 10_000);
			assert.deepEqual([(await lines(/^touch-begin touchscreen/)).length, (await lines(/^touch-update touchscreen/)).length], [1, 3]);
			// Two at once need hid-multitouch. A kernel without it has the first finger only.
			const many = (await d.sh("ls /sys/bus/hid/drivers")).includes("hid-multitouch") ? 2 : 1;
			await d.sh(": >/tmp/in");
			await fingers(2, 200, 210, 220);
			await d.until("the end of each touch", async () => (await lines(/^touch-end/)).length === many, 10_000);
			const order = (await lines(/^touch-(begin|end)/)).map((l) => l[0]);
			assert.deepEqual(order, [...Array(many).fill("touch-begin"), ...Array(many).fill("touch-end")], "both fingers are down together");
			await pen("mouseMoved", 200, 0);
			await takes("pen");
			// X makes a device for the tip when it first comes near.
			let x = 200;
			await d.until("the tip", async () => (await pen("mouseMoved", x++, 0), (await user("xinput list --name-only")).includes("web pen Pen")), 20_000, 200);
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
			return `${many} finger${many > 1 ? "s" : ""} at once, pressure ${pressed.filter((p) => p).join(" ")}, ${small ? "small steps" : "whole clicks"} of the wheel`;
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
	// A program that does not answer holds back its own input only.
	await check("hung-program", async () => {
		await freshEditor();
		// Below the editor, which does not draw again what the menu covered.
		const look = () => d.eval<string>("lab.pixels({ x: 10, y: lab.view.screen.height - 160, width: 100, height: 100 }).join()");
		const menu = async () => {
			const before = await look(), t = Date.now(), h = await d.eval<number>("lab.view.screen.height");
			await d.page.mouse.click(35, h - 16);
			await d.until("the start menu", async () => await look() !== before, 15_000);
			const ms = Date.now() - t;
			await sleep(500);
			await d.page.keyboard.press("Escape");
			await d.until("the menu goes", async () => await look() === before, 15_000);
			return ms;
		};
		await menu();
		await d.sh("pkill -STOP -x l3afpad");
		try {
			await d.page.mouse.click(400, 200);
			const first = await menu();
			await d.page.mouse.click(400, 200);
			const second = await menu();
			assert.ok(first < 8000 && second < 2500, `the menu came after ${first} and ${second} ms`);
			return `the start menu came ${first} ms after a click into it, and ${second} ms after the next one`;
		} finally {
			await d.sh("pkill -CONT -x l3afpad");
		}
	});
	await check("typing-after-that", async () => {
		await d.page.mouse.click(400, 200);
		await d.page.keyboard.type("it answers again", { delay: 60 });
		assert.equal(await copyAll((s) => s === "it answers again"), "it answers again");
	});
});
