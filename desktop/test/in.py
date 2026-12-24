# SPDX-License-Identifier: 0BSD
# What a GTK program gets from a finger, a pen and the wheel: one line for each event,
# type, source, turns to the side and down, pressure, y.
import gi
gi.require_version("Gtk", "3.0")
from gi.repository import Gdk, Gtk
w, a, M = Gtk.Window(), Gtk.DrawingArea(), Gdk.EventMask
a.add_events(M.SMOOTH_SCROLL_MASK | M.SCROLL_MASK | M.TOUCH_MASK | M.POINTER_MOTION_MASK | M.BUTTON_PRESS_MASK | M.BUTTON_RELEASE_MASK)
out = open("/tmp/in", "w", buffering=1)
def got(_, e):
    if e.get_coords()[0]:
        dx, dy = e.get_scroll_deltas()[1:] if e.type == Gdk.EventType.SCROLL else (0, 0)
        out.write("%s %s %.3f %.3f %.2f %d\n" % (e.type.value_nick, e.get_source_device().get_source().value_nick, dx, dy, e.get_axis(Gdk.AxisUse.PRESSURE)[1], e.get_coords()[2]))
a.connect("event", got)
w.add(a)
w.set_default_size(700, 400)
w.show_all()
# Each point, and not one for each picture.
a.get_window().set_event_compression(False)
Gtk.main()
