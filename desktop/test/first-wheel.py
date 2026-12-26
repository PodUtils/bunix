# SPDX-License-Identifier: 0BSD
# Observe GTK 3 scroll events on the released desktop, which has no PyGObject.
import ctypes as c

gtk = c.CDLL("libgtk-3.so.0")
gdk = c.CDLL("libgdk-3.so.0")
gobject = c.CDLL("libgobject-2.0.so.0")
P = c.c_void_p


def prototype(lib, name, result, *arguments):
    fn = getattr(lib, name)
    fn.restype = result
    fn.argtypes = arguments
    return fn


prototype(gtk, "gtk_init", None, P, P)(None, None)
window = prototype(gtk, "gtk_window_new", P, c.c_int)(0)
area = prototype(gtk, "gtk_drawing_area_new", P)()
prototype(gtk, "gtk_window_set_title", None, P, c.c_char_p)(window, b"Wheel events")
prototype(gtk, "gtk_window_set_default_size", None, P, c.c_int, c.c_int)(window, 320, 240)
prototype(gtk, "gtk_container_add", None, P, P)(window, area)
prototype(gtk, "gtk_widget_add_events", None, P, c.c_int)(area, (1 << 12) | (1 << 13) | (1 << 21) | (1 << 23))

callback = c.CFUNCTYPE(c.c_int, P, P, P)
connect = prototype(gobject, "g_signal_connect_data", c.c_ulong, P, c.c_char_p, callback, P, P, c.c_int)
deltas = prototype(gdk, "gdk_event_get_scroll_deltas", c.c_int, P, c.POINTER(c.c_double), c.POINTER(c.c_double))
direction = prototype(gdk, "gdk_event_get_scroll_direction", c.c_int, P, c.POINTER(c.c_int))


@callback
def scroll(widget, event, data):
    x, y = c.c_double(), c.c_double()
    way = c.c_int()
    if deltas(event, c.byref(x), c.byref(y)):
        print("delta", x.value, y.value, flush=True)
    elif direction(event, c.byref(way)):
        print("direction", way.value, flush=True)
    return 0


@callback
def enter(widget, event, data):
    print("enter", flush=True)
    return 0


@callback
def leave(widget, event, data):
    print("leave", flush=True)
    return 0


connect(area, b"scroll-event", scroll, None, None, 0)
connect(area, b"enter-notify-event", enter, None, None, 0)
connect(area, b"leave-notify-event", leave, None, None, 0)
prototype(gtk, "gtk_widget_show_all", None, P)(window)
prototype(gtk, "gtk_main", None)()
