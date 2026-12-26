# SPDX-License-Identifier: 0BSD
# Send a click and one letter through X11 without the page or desktop agent.
import ctypes as c
import sys

x = c.CDLL("libX11.so.6")
test = c.CDLL("libXtst.so.6")
x.XOpenDisplay.argtypes = [c.c_char_p]
x.XOpenDisplay.restype = c.c_void_p
display = x.XOpenDisplay(None)
if not display:
    sys.exit("cannot open the X display")
x.XKeysymToKeycode.argtypes = [c.c_void_p, c.c_ulong]
code = x.XKeysymToKeycode(display, ord("y"))
if not code:
    sys.exit("no key for y")
for fn, detail in [(test.XTestFakeButtonEvent, 1), (test.XTestFakeKeyEvent, code)]:
    fn.argtypes = [c.c_void_p, c.c_uint, c.c_int, c.c_ulong]
    for down in [1, 0]:
        if not fn(display, detail, down, 0):
            sys.exit("XTEST did not accept the event")
x.XSync.argtypes = [c.c_void_p, c.c_int]
x.XSync(display, 0)
