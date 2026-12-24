# SPDX-License-Identifier: 0BSD
# A program with OpenGL, through GLX: it says its renderer and draws one red picture.
import ctypes, gi
gi.require_version("Gtk", "3.0")
from gi.repository import Gtk
gl, w, a = ctypes.CDLL("libGL.so.1"), Gtk.Window(), Gtk.GLArea()
gl.glClearColor.argtypes = [ctypes.c_float] * 4
gl.glGetString.restype = ctypes.c_char_p
def draw(area, context):
    print(area.get_error() or context.get_version(), gl.glGetString(0x1F01).decode(), flush=True)
    gl.glClearColor(1, 0, 0, 1)
    gl.glClear(0x4000)
    return True
a.connect("render", draw)
w.add(a)
w.set_default_size(300, 300)
w.show_all()
Gtk.main()
