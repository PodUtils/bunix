// SPDX-License-Identifier: 0BSD
// What the user does comes to the right program in its order: keys, clicks,
// a finger, a pen, the wheel, also when Linux is busy or a program hangs.
//
//   node desktop/test/input.ts [NAME...]      only these checks
//
// Environment: see desk.ts. SHOT: a directory for a picture after each check.

import assert from "node:assert/strict";
import { binary, check, clickStart, copyAll, d, firstLine, freshEditor, main, program, SCRIPT, user } from "./checks.ts";
import { sleep } from "./desk.ts";

await main(async () => {
	await check("order-of-input", async () => {
		try {
			// Clicks and letters without any pause: a window gets each one, in the order and at the place of the page.
			await binary("evshow");
			await d.sh("pkill l3afpad; true"); // The window must be at the top left.
			await d.sh(`printf '#!/bin/sh\\nexec /tmp/evshow >/tmp/events\\n' >/tmp/show; chmod 755 /tmp/show; ${SCRIPT} run -- /tmp/show`);
			// icesh waits for ever for this window, which says nothing about itself.
			await d.until("the program", async () => (await d.sh("pgrep -c evshow")).startsWith("1"), 20_000);
			await d.eval("lab.calm(1000, 0.3)");
			const keys = { KeyA: 38, KeyB: 56, KeyC: 54, KeyD: 40 }, want: string[] = [];
			// The title bar over the window has another height in each look.
			await d.page.mouse.click(300, 200);
			const top = 200 - await d.until("the first click", async () => Number(/^\d+ button 1 at \d+ (\d+)/m.exec((await d.sh("cat /tmp/events")).replaceAll("\0", ""))?.[1] ?? 0), 10_000);
			// Its end too, or that comes into the empty list.
			await d.until("the end of the first click", async () => /^\d+ button up 1 at /m.test((await d.sh("cat /tmp/events")).replaceAll("\0", "")), 10_000);
			await d.sh("chmod 666 /tmp/events; : >/tmp/events; systemd-run --quiet --unit=hog sh -c 'while :; do :; done'");
			for (let i = 0; i < 40; i++) {
				const y = 34 + ((i * 5) % 14) * 19, [name, code] = Object.entries(keys)[i % 4]!;
				await d.page.mouse.click(300, y + top);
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
				await d.page.mouse.click(300, 88 + top);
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
			return `${want.length} events and a delayed acknowledgement`;
		} finally {
			// Its window must not lie where the next checks click.
			await d.sh("pkill evshow; systemctl stop hog 2>/dev/null; true");
		}
	});
	// The speed of a fast person, and as fast as the browser can send it, while a program takes the CPU: each letter is where the click was.
	for (const [name, wait, between] of [["click-then-type", 100, 60], ["click-then-type-fast", 0, 0]] as const) await check(name, async () => {
		const lines = 14, want: string[] = Array(lines).fill("");
		await freshEditor();
		const first = await firstLine();
		for (let i = 0; i < lines; i++) await d.page.keyboard.press("Enter");
		await d.eval("lab.calm(700, 0.3)");
		await d.sh("systemd-run --quiet --unit=hog sh -c 'while :; do :; done'");
		for (let i = 0; i < 30; i++) {
			const at = (i * 5) % lines, c = "abcdefghij"[i % 10]!;
			await d.page.mouse.click(400, first + at * 19);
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
	await check("selection-race", async () => {
		await binary("primary");
		await d.sh("pkill -STOP -x web-desktop-age");
		try {
			const said = await user("/tmp/primary; echo rc=$?");
			assert.match(said, /rc=0/, said);
		} finally {
			await d.sh("pkill -CONT -x web-desktop-age");
		}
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
	// A program with OpenGL finds GLX, and the page shows what it drew. Nobody else pays for it.
	await check("opengl", async () => {
		const maps = (name: string) => d.sh(`grep -cE 'LLVM|gallium' /proc/$(pgrep -x ${name})/maps; true`);
		assert.equal((await maps("Xorg")).trim(), "0", "X announces GLX without the renderer");
		await freshEditor();
		assert.equal((await maps("l3afpad")).trim(), "0", "the editor does not load it to look for its visuals");
		// What the agent told GTK is what GTK finds by itself.
		const visuals = () => user(`python3 -c '
import gi
gi.require_version("Gtk", "3.0")
gi.require_version("GdkX11", "3.0")
from gi.repository import Gdk, GdkX11
s = Gdk.Screen.get_default()
print([(v.get_depth(), v.get_red_pixel_details()[0], v.get_visual_type().value_nick) for v in (s.get_system_visual(), s.get_rgba_visual())])' 2>/dev/null`);
		const told = await visuals();
		assert.match(told, /^\[\(24, .*\), \(32, /);
		await user("python3 -c 'import ctypes; x = ctypes.CDLL(\"libX11.so.6\"); x.XOpenDisplay.restype = ctypes.c_void_p; x.XDefaultRootWindow.restype = x.XInternAtom.restype = ctypes.c_ulong; D = ctypes.c_void_p(x.XOpenDisplay(None)); x.XDeleteProperty(D, ctypes.c_ulong(x.XDefaultRootWindow(D)), ctypes.c_ulong(x.XInternAtom(D, b\"GDK_VISUALS\", 0))); x.XSync(D, 0)'");
		assert.equal(await visuals(), told);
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
	// The devices are with a service: a program of the user must not make one of any other kind.
	await check("uhid-is-closed", async () => {
		assert.match(await user("python3 -c 'open(\"/dev/uhid\", \"r+b\", buffering=0)' 2>&1; true"), /PermissionError/);
		assert.equal((await d.sh("systemctl is-active web-desktop-hid.socket")).trim(), "active");
	});
	await check("finger-over-a-save", async () => {
		const cdp = await (d.page as unknown as { context(): { newCDPSession(p: unknown): Promise<{ send(m: string, a: object): Promise<void> }> } }).context().newCDPSession(d.page);
		const touch = (type: string, y?: number) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: y ? [{ x: 700, y, id: 0 }] : [] });
		await d.until("the touch device", () => d.eval("lab.view.agent.takes('touch')"), 20_000);
		await d.sh(`${SCRIPT} run -- sh -c 'exec stdbuf -oL xinput test-xi2 --root >/tmp/xi'`);
		await d.until("the listener", async () => (await d.sh("cat /tmp/xi 2>/dev/null || true")).length, 20_000);
		await sleep(1000);
		const counts = async () => {
			const xi = await d.sh("cat /tmp/xi");
			return ["RawTouchBegin", "RawTouchEnd"].map((k) => xi.split(`(${k})`).length - 1);
		};
		await touch("touchStart", 300);
		await d.until("the finger", async () => (await counts())[0] === 1, 10_000);
		await d.eval("(async () => { lab.view.pause(); await lab.machine.suspend(); await lab.machine.resume(); })()");
		await d.until("the new worker", () => d.eval("lab.view.live && lab.view.agent.up && lab.view.agent.takes('touch')"), 30_000);
		await touch("touchMove", 320);
		await sleep(1000);
		assert.deepEqual(await counts(), [1, 0], "the finger stays down");
		await touch("touchEnd");
		await d.until("the end of the touch", async () => (await counts())[1] === 1, 10_000);
		// A page that lost the finger, as one that loaded again: nothing stays down.
		await touch("touchStart", 300);
		await d.until("the second finger", async () => (await counts())[0] === 2, 10_000);
		await d.eval("(async () => { lab.view.pause(); await lab.machine.suspend(); lab.view.box.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 0 })); window.dispatchEvent(new Event('blur')); await lab.machine.resume(); })()");
		await d.until("the end of the second finger", async () => (await counts())[1] === 2, 30_000);
		await touch("touchEnd");
		await d.sh("pkill -x xinput; true");
		return `${(await counts()).join(" and ")} begins and ends for two fingers`;
	});
	// A letter waits for the program that got the click, also when that hangs for longer than anybody waits.
	await check("stalled-editor", async () => {
		await d.sh("pkill l3afpad; true");
		await user("printf 'first\\nsecond\\nthird\\n' >/tmp/lines.txt");
		await d.sh(`${SCRIPT} run -- l3afpad /tmp/lines.txt`);
		await d.until("the editor", async () => (await user("icesh -f getWindowTitle")).includes("lines.txt"), 60_000);
		await d.eval("lab.calm(700, 0.3)");
		await d.page.keyboard.press("Control+Home");
		const first = await firstLine();
		let want = "first\nsecond\nthird\n";
		for (const [letter, ms] of [["a", 0], ["b", 7000]] as const) {
			await d.page.keyboard.press("Control+Home");
			await d.eval("lab.calm(500, 0.3)");
			if (ms) await d.sh("pkill -STOP -x l3afpad");
			await d.page.mouse.click(400, first + 19);
			await d.page.keyboard.press(letter);
			await sleep(ms);
			if (ms) await d.sh("pkill -CONT -x l3afpad");
			await d.page.keyboard.press("Control+s");
			want = want.replace("\nthird", `${letter}\nthird`);
			let got = "";
			await d.until("the saved letter", async () => (got = await user("cat /tmp/lines.txt")) === want, 20_000).catch(() => {});
			assert.equal(got, want, `the letter ${letter} after a click on the second line`);
		}
	});
	// A program that does not answer holds back its own input only.
	await check("hung-program", async () => {
		await freshEditor();
		await clickStart();
		await d.sh("pkill -STOP -x l3afpad");
		try {
			await d.page.mouse.click(400, 200);
			const first = await clickStart();
			await d.page.mouse.click(400, 200);
			const second = await clickStart();
			// A letter for it stays its letter: with one, the way out takes some seconds.
			await d.page.mouse.click(400, 200);
			await d.page.keyboard.press("x");
			const third = await clickStart();
			assert.ok(first < 2500 && second < 2500 && third < 8000, `the menu came after ${first}, ${second} and ${third} ms`);
			return `the start menu came ${first} and ${second} ms after a click into it, and ${third} ms after a click and a letter`;
		} finally {
			await d.sh("pkill -CONT -x l3afpad");
		}
	});
	await check("typing-after-that", async () => {
		await d.page.mouse.click(400, 200);
		await d.page.keyboard.type("it answers again", { delay: 60 });
		assert.equal(await copyAll((s) => s === "xit answers again"), "xit answers again");
	});
	// The last one: touch and pen do not come back by themselves after their service has ended.
	// The agent ends and starts again, or the service with the devices ends: each line of the pen comes to the program, as one of the mouse while there is no pen.
	await check("pen-without-the-agent", async () => {
		await d.sh("pkill l3afpad; true"); // The window must be at the top left.
		await program("in.py");
		await d.sh(`rm -f /tmp/in; ${SCRIPT} run -- python3 /tmp/in.py`);
		const cdp = await (d.page as unknown as { context(): { newCDPSession(p: unknown): Promise<{ send(m: string, a: object): Promise<void> }> } }).context().newCDPSession(d.page);
		const pen = (type: string, x: number, force: number) => cdp.send("Input.dispatchMouseEvent", { type, x, y: 200, force, buttons: force ? 1 : 0, button: type === "mouseMoved" ? "none" : "left", pointerType: "pen", clickCount: 1 });
		const line = async () => {
			await pen("mouseMoved", 300, 0);
			await pen("mousePressed", 300, 0.5);
			await pen("mouseMoved", 340, 0.5);
			await pen("mouseReleased", 340, 0);
		};
		const presses = async () => (await d.sh("cat /tmp/in 2>/dev/null || true")).split("\n").filter((l) => l.startsWith("button-press")).map((l) => l.split(" ")[1]);
		try {
			await d.until("the program", async () => (await d.sh("cat /tmp/in 2>/dev/null || true")).length || (await pen("mouseMoved", 300 + Math.random() * 50, 0), false), 30_000);
			await sleep(1500);
			const sees = async (n: number) => d.until(`line ${n}`, async () => (await presses()).length === n, 15_000);
			await line();
			await sees(1);
			await d.sh("pkill -x web-desktop-age");
			await d.until("the page knows", () => d.eval("!lab.view.agent.up"), 10_000, 20);
			await line();
			await sees(2);
			await d.until("the agent", () => d.eval("lab.view.agent.up"), 30_000);
			await line();
			await sees(3);
			// X opens a new device twice before it reads it. The first line at the moment when the page has a pen again must come too.
			await d.sh("pkill -x web-desktop-age");
			await d.until("the page knows again", () => d.eval("!lab.view.agent.up"), 10_000, 20);
			await d.until("a pen again", () => d.eval("lab.view.agent.takes('pen')"), 30_000, 5);
			await line();
			await sees(4);
			assert.equal((await presses()).at(-1), "pen");
			// A pen that never hovers: X makes its device only when it comes near, which is the moment of the press.
			await d.sh("pkill -x web-desktop-age");
			await d.until("the page knows once more", () => d.eval("!lab.view.agent.up"), 10_000, 20);
			await d.until("a pen that comes down at once", () => d.eval("lab.view.agent.takes('pen')"), 30_000, 5);
			await sleep(500);
			for (const [type, x, force] of [["mousePressed", 300, 0.5], ["mouseMoved", 340, 0.5], ["mouseReleased", 340, 0]] as const) await pen(type, x, force);
			await sees(5);
			assert.equal((await presses()).at(-1), "pen");
			// Only the service with the devices ends, while the pen is over the screen.
			await pen("mouseMoved", 300, 0);
			await d.sh("systemctl kill -s KILL web-desktop-hid.service");
			await d.until("the page knows of the service", () => d.eval("!lab.view.agent.takes('pen')"), 10_000, 20);
			await line();
			await sees(6);
			assert.equal((await presses()).at(-1), "mouse");
			return `six lines: ${(await presses()).join(", ")}`;
		} finally {
			await d.sh("pkill -f /tmp/in.py; true");
		}
	});
});
