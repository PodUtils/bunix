/* SPDX-License-Identifier: 0BSD */
/* The settings that all GTK programs take while they run: the theme, the
 * icons, the font, the pointer. It is the protocol XSETTINGS; the property of
 * a window of ours holds them, so no other process is needed. */
#include "look.h"
#include <X11/Xatom.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static unsigned char data[1024];
static size_t size;
static int count;

static void bytes(const void *p, size_t n) {
	if (size + n + 4 > sizeof data) return;
	memcpy(data + size, p, n), size += n;
	while (size & 3) data[size++] = 0;
}
static void head(int type, const char *name) {
	unsigned char h[4] = { type, 0, strlen(name), strlen(name) >> 8 };
	u32 serial = 0;
	bytes(h, 4), bytes(name, strlen(name)), bytes(&serial, 4), count++;
}
static void number(const char *name, u32 v) { head(0, name), bytes(&v, 4); }
static void string(const char *name, const char *v) {
	u32 n = strlen(v);
	head(1, name), bytes(&n, 4), bytes(v, n);
}
void xsettings_open(int dpi) {
	Atom own = XInternAtom(dpy, "_XSETTINGS_S0", False), what = XInternAtom(dpy, "_XSETTINGS_SETTINGS", False);
	Window w = XCreateSimpleWindow(dpy, root, -10, -10, 1, 1, 0, 0, 0);
	const char *theme = look.dark ? "bunix-dark" : "bunix-light";
	u32 order = 0; /* low byte first; the number of settings follows below */
	bytes(&order, 4), bytes(&order, 4), bytes(&order, 4);
	string("Net/ThemeName", theme), string("Net/IconThemeName", theme);
	string("Gtk/FontName", "Atkinson Hyperlegible Next 10.5"), string("Gtk/CursorThemeName", look.dark ? "bunix-white" : "bunix-black");
	number("Gtk/CursorThemeSize", S(24)), number("Xft/DPI", dpi * 1024), number("Gdk/WindowScalingFactor", dpi >= 180 ? 2 : 1), number("Gdk/UnscaledDPI", (dpi >= 180 ? dpi / 2 : dpi) * 1024), number("Xft/Antialias", 1), number("Xft/Hinting", 1);
	string("Xft/HintStyle", "hintslight"), string("Xft/RGBA", "none"), number("Gtk/EnableAnimations", 0), number("Net/DoubleClickTime", look.double_click);
	number("Gtk/ShellShowsMenubar", 0), string("Gtk/DecorationLayout", "icon:minimize,maximize,close");
	memcpy(data + 8, &count, 4);
	XChangeProperty(dpy, w, what, what, 8, PropModeReplace, data, size);
	XSetSelectionOwner(dpy, own, w, CurrentTime);
	XEvent e = { .xclient = { .type = ClientMessage, .window = root, .message_type = XInternAtom(dpy, "MANAGER", False), .format = 32, .data.l = { CurrentTime, own, w } } };
	XSendEvent(dpy, root, False, StructureNotifyMask, &e);
}
