/* SPDX-License-Identifier: 0BSD */
/* The tray: small pictures that programs put beside the clock (the protocol of
 * freedesktop.org, "system tray"). A program that hides in it, for example a
 * player, would be lost without one. The windows belong to the programs; we
 * only give them a place in the bar. */
#include "look.h"
#include <X11/Xatom.h>

enum { MOST = 8 };
static Window icons[MOST], bar;
static int count;
static Atom opcode;

/* The bar is there: tell all programs that they may come. */
void tray_open(Window in) {
	Atom own = XInternAtom(dpy, "_NET_SYSTEM_TRAY_S0", False);
	bar = in, opcode = XInternAtom(dpy, "_NET_SYSTEM_TRAY_OPCODE", False);
	XSetSelectionOwner(dpy, own, bar, CurrentTime);
	XEvent e = { .xclient = { .type = ClientMessage, .window = root, .message_type = XInternAtom(dpy, "MANAGER", False), .format = 32, .data.l = { CurrentTime, own, bar } } };
	XSendEvent(dpy, root, False, StructureNotifyMask, &e);
}
int tray_count(void) { return count; }
/* Each icon gets a square in r, from the left. */
void tray_place(Rect r) {
	int size = S(20);
	for (int i = 0; i < count; i++) XMoveResizeWindow(dpy, icons[i], r.x + i * S(28) + S(4), r.y + (r.h - size) / 2, size, size);
}
static void leave(Window w) {
	for (int i = 0; i < count; i++) {
		if (icons[i] != w) continue;
		icons[i] = icons[--count];
		bar_draw();
		return;
	}
}
int tray_event(XEvent *e) {
	if (e->type == DestroyNotify) return leave(e->xdestroywindow.window), 0;
	if (e->type == ReparentNotify && e->xreparent.parent != bar) return leave(e->xreparent.window), 0;
	if (e->type != ClientMessage || e->xclient.message_type != opcode || e->xclient.data.l[1] != 0 || count == MOST) return 0;
	Window w = e->xclient.data.l[2];
	XSetWindowAttributes a = { .background_pixel = look.bar & 0xffffff };
	XSelectInput(dpy, w, StructureNotifyMask);
	XChangeWindowAttributes(dpy, w, CWBackPixel, &a);
	XReparentWindow(dpy, w, bar, 0, 0);
	/* "You are embedded", version 0, and we show it. */
	XEvent m = { .xclient = { .type = ClientMessage, .window = w, .message_type = XInternAtom(dpy, "_XEMBED", False), .format = 32, .data.l = { CurrentTime, 0, 0, bar, 0 } } };
	XSendEvent(dpy, w, False, NoEventMask, &m);
	XMapRaised(dpy, w);
	icons[count++] = w;
	bar_draw();
	return 1;
}
