// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { drop } from "../../../mem/test/leftovers.ts";
import { Bench } from "../case.ts";
import { linux, ready, RUN, until } from "../desktop-steps.ts";

// Both programs request full screen from the Linux window manager.
const program = `import ctypes as C
import sys

# The desktop includes GTK 3. Its Python bindings are optional.
gtk = C.CDLL("libgtk-3.so.0")
P, I, D = C.c_void_p, C.c_int, C.c_double
def bind(lib, name, result, *args):
    fn = getattr(lib, name)
    fn.restype, fn.argtypes = result, args
    return fn

bind(gtk, "gtk_init", None, P, P)(None, None)
window = bind(gtk, "gtk_window_new", P, I)(0)
bind(gtk, "gtk_window_set_title", None, P, C.c_char_p)(window, b"Input canvas")
callbacks = []
def signal(widget, name, function):
    handler = C.CFUNCTYPE(I, P, P, P)(function)
    callbacks.append(handler)
    bind(gtk, "g_signal_connect_data", C.c_ulong, P, C.c_char_p, P, P, P, I)(
        widget, name, handler, None, None, 0)

points = []
if sys.argv[1] == "gl":
    area = bind(gtk, "gtk_gl_area_new", P)()
    gl = C.CDLL("libGL.so.1")
    def render(widget, context, data):
        bind(gl, "glClearColor", None, *([C.c_float] * 4))(1, 0, 0, 1)
        bind(gl, "glClear", None, C.c_uint)(0x4000)
        print("renderer", bind(gl, "glGetString", C.c_char_p, C.c_uint)(0x1F01), flush=True)
        return 1
    signal(area, b"render", render)
else:
    area = bind(gtk, "gtk_drawing_area_new", P)()
    rectangle = bind(gtk, "cairo_rectangle", None, P, D, D, D, D)
    fill = bind(gtk, "cairo_fill", None, P)
    def paint(widget, context, data):
        for x, y in points:
            rectangle(context, x, y, 5, 5)
        fill(context)
        return 1
    signal(area, b"draw", paint)

source_device = bind(gtk, "gdk_event_get_source_device", P, P)
device_kind = bind(gtk, "gdk_device_get_source", I, P)
event_type = bind(gtk, "gdk_event_get_event_type", I, P)
axis = bind(gtk, "gdk_event_get_axis", I, P, I, C.POINTER(D))
coords = bind(gtk, "gdk_event_get_coords", I, P, C.POINTER(D), C.POINTER(D))
redraw = bind(gtk, "gtk_widget_queue_draw", None, P)
# Names from GdkEventType and GdkInputSource.
events = {3: "motion-notify", 4: "button-press", 7: "button-release",
          37: "touch-begin", 38: "touch-update", 39: "touch-end"}
devices = {0: "mouse", 1: "pen", 5: "touchscreen"}
def received(widget, event, data):
    name = events.get(event_type(event))
    source = source_device(event)
    if name and source:
        x, y, pressure = D(), D(), D()
        kind = devices.get(device_kind(source))
        axis(event, 3, C.byref(pressure))
        print(name, kind, round(pressure.value, 2), flush=True)
        if sys.argv[1] == "drawing" and coords(event, C.byref(x), C.byref(y)):
            points.append((x.value, y.value))
            redraw(area)
    return 0

bind(gtk, "gtk_widget_add_events", None, P, I)(area, (1<<22) | (1<<2) | (1<<8) | (1<<9))
signal(area, b"event", received)
bind(gtk, "gtk_container_add", None, P, P)(window, area)
bind(gtk, "gtk_window_fullscreen", None, P)(window)
bind(gtk, "gtk_widget_show_all", None, P)(window)
gdk_window = bind(gtk, "gtk_widget_get_window", P, P)(area)
bind(gtk, "gdk_window_set_event_compression", None, P, I)(gdk_window, 0)
bind(gtk, "gtk_main", None)()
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
			const state = () => t.must("DISPLAY=:0 xprop -name 'Input canvas' _NET_WM_STATE", "user");
			const log = () => t.must("cat /tmp/input-canvas.log");
			try {
				await until("guest full screen", async () => (await state()).includes("_NET_WM_STATE_FULLSCREEN"));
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
				assert.match(await state(), /_NET_WM_STATE_FULLSCREEN/);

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
				assert.match(await state(), /_NET_WM_STATE_FULLSCREEN/);
			} catch (e) {
				const window = await t.sh("DISPLAY=:0 xprop -name 'Input canvas' _NET_WM_STATE", "user");
				throw new Error(`${String(e)}. Guest window: ${window.stdout}${window.stderr}. Program output:\n${(await log()).slice(-2000)}`, { cause: e });
			}
		} finally {
			await x.b?.close();
			await x.s.stop();
			drop(x.dir);
		}
	});
}
