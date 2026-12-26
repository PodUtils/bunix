// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { drop } from "../../../mem/test/leftovers.ts";
import { Bench } from "../case.ts";
import { linux, ready, RUN, until } from "../desktop-steps.ts";

// Both programs request full screen from the Linux window manager.
const program = `import ctypes, sys, gi
gi.require_version("Gtk", "3.0")
from gi.repository import Gdk, Gtk
w = Gtk.Window(title="Input canvas")
gl_mode = sys.argv[1] == "gl"
a = Gtk.GLArea() if gl_mode else Gtk.DrawingArea()
points = []
def paint(widget, cr):
    for x, y in points:
        cr.rectangle(x, y, 5, 5)
    cr.fill()
if gl_mode:
    gl = ctypes.CDLL("libGL.so.1")
    gl.glGetString.restype = ctypes.c_char_p
    gl.glClearColor.argtypes = [ctypes.c_float] * 4
    def render(widget, context):
        gl.glClearColor(1, 0, 0, 1)
        gl.glClear(0x4000)
        print("renderer", gl.glGetString(0x1F01), flush=True)
        return True
    a.connect("render", render)
else:
    a.connect("draw", paint)
def input_event(widget, event):
    source = event.get_source_device()
    if not source or not event.get_coords()[0]:
        return False
    kind = source.get_source().value_nick
    if kind in ("touchscreen", "pen", "mouse"):
        pressure = event.get_axis(Gdk.AxisUse.PRESSURE)[1]
        print(event.type.value_nick, kind, round(pressure, 2), flush=True)
        if not gl_mode:
            points.append(event.get_coords()[1:])
            a.queue_draw()
    return False
a.add_events(Gdk.EventMask.TOUCH_MASK | Gdk.EventMask.BUTTON_PRESS_MASK |
             Gdk.EventMask.BUTTON_RELEASE_MASK | Gdk.EventMask.POINTER_MOTION_MASK)
a.connect("event", input_event)
def state(widget, event):
    with open("/tmp/canvas-state", "w") as out:
        out.write("full" if event.new_window_state & Gdk.WindowState.FULLSCREEN else "window")
w.connect("window-state-event", state)
w.add(a)
w.fullscreen()
w.show_all()
a.get_window().set_event_compression(False)
Gtk.main()
`;

for (const mode of ["drawing", "gl"]) {
	test(`${mode} receives input in guest full screen and the page can leave`, {
		skip: process.env.IMMERSIVE_PROGRAMS !== "1",
	}, async () => {
		const x = new Bench(`immersive-${mode}`);
		await x.s.start();
		try {
			await x.browser();
			const t = await linux(x), { p } = t;
			if (await p.evaluate("document.getElementById('desktop').hidden")) await p.click("#m-desktop");
			await ready(t);
			const source = Buffer.from(program).toString("base64");
			await t.must(`echo '${source}' | base64 -d >/tmp/input-canvas.py`);
			await t.must(`${RUN} sh -c 'exec python3 /tmp/input-canvas.py ${mode} >/tmp/input-canvas.log 2>&1'`);
			const state = () => t.must("cat /tmp/canvas-state");
			const log = () => t.must("cat /tmp/input-canvas.log");
			try {
				await until("guest full screen", async () => (await state()) === "full");
				if (mode === "gl") await until("GL renderer", async () => /renderer b'[^']+'/.test(await log()));
				assert.equal(await p.evaluate("!!document.fullscreenElement"), false);
				await p.click("#m-full");
				await t.waitFor("document.fullscreenElement === document.documentElement");
				const cdp = await p.context().newCDPSession(p);
				const touch = (type: string, x?: number) => cdp.send("Input.dispatchTouchEvent", {
					type, touchPoints: x === undefined ? [] : [{ x, y: 300, id: 1 }],
				});
				const pen = (type: string, x: number, force: number) => cdp.send("Input.dispatchMouseEvent", {
					type, x, y: 300, force, buttons: force ? 1 : 0,
					button: type === "mouseMoved" ? "none" : "left", pointerType: "pen", clickCount: 1,
				});
				await touch("touchStart", 300);
				await touch("touchEnd");
				await pen("mouseMoved", 310, 0);
				let hover = 310;
				await until("Linux pen and touch devices", async () => {
					await pen("mouseMoved", ++hover, 0);
					const devices = await t.must("DISPLAY=:0 xinput list --name-only", "user");
					return devices.includes("web touch screen") && devices.includes("web pen Pen");
				});
				await touch("touchStart", 300);
				await touch("touchMove", 340);
				await touch("touchEnd");
				await pen("mousePressed", 300, 0.25);
				await pen("mouseMoved", 315, 0.5);
				await pen("mouseMoved", 340, 0.75);
				await pen("mouseReleased", 340, 0);
				await until("touch and pen stroke in the program", async () => {
					const events = await log();
					return /touch-update touchscreen/.test(events) && /touch-end touchscreen/.test(events)
						&& /motion-notify pen 0\.5\b/.test(events) && /motion-notify pen 0\.75\b/.test(events);
				});
				await p.click("#full-exit");
				await t.waitFor("!document.fullscreenElement");
				assert.equal(await state(), "full");

				await p.click('#desktop [role="application"]');
				await p.keyboard.press("Control+Alt+End");
				await p.click('.dw dialog[open] label:has-text("keep the pointer") input');
				await p.click(".dw dialog[open] button.main");
				await p.click("#m-full");
				await t.waitFor("!!document.fullscreenElement");
				if (!await p.evaluate("!!document.pointerLockElement")) await p.click('#desktop [role="application"]');
				await t.waitFor("document.pointerLockElement?.getAttribute('role') === 'application'");
				await t.must(": >/tmp/input-canvas.log", "user");
				await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: 320, y: 300, button: "left", buttons: 1, clickCount: 1 });
				await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: 320, y: 300, button: "left", buttons: 0, clickCount: 1 });
				await until("captured mouse click in the program", async () => /button-release mouse/.test(await log()));
				await p.keyboard.press("Control+Alt+Enter");
				await t.waitFor("!document.fullscreenElement && !document.pointerLockElement");
				assert.equal(await state(), "full");
			} catch (e) {
				throw new Error(`${String(e)}. Program output:\n${(await log()).slice(-2000)}`, { cause: e });
			}
		} finally {
			await x.b?.close();
			await x.s.stop();
			drop(x.dir);
		}
	});
}
