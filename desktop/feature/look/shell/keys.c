/* SPDX-License-Identifier: 0BSD */
/* What a person knows from Windows: the Windows key and its friends, and a
 * window that is dragged to an edge of the screen and fills half of it.
 *
 * The key alone opens the start menu when it goes up. With another key it is
 * a short cut. The window manager moves the windows; we only look where the
 * pointer is while a window moves, ten times in a second, and never else. */
#include "tasks.h"
#include <X11/Xatom.h>
#include <X11/keysym.h>
#include <stdlib.h>
#include <string.h>

enum { LEFT = 1, RIGHT, FULL };
static int down, used, moving, target, first_w, first_h, resized;
static Window moved;
static Window lines[4];
static struct { Window id; int x, y, w, h; } old[16]; /* the place before a half */
static int nold;

void keys_open(void) {
	KeyCode l = XKeysymToKeycode(dpy, XK_Super_L), r = XKeysymToKeycode(dpy, XK_Super_R);
	if (l) XGrabKey(dpy, l, AnyModifier, root, False, GrabModeAsync, GrabModeAsync);
	if (r) XGrabKey(dpy, r, AnyModifier, root, False, GrabModeAsync, GrabModeAsync);
}
static Rect room(int side) {
	int h = bar_start().y;
	return side == FULL ? (Rect){ 0, 0, sw, h } : (Rect){ side == LEFT ? 0 : sw / 2, 0, side == LEFT ? sw / 2 : sw - sw / 2, h };
}
static void set_maxed(Window w, int on) { x_tell(w, atoms[A_STATE], on, atoms[A_MAXED], atoms[A_MAXED_H]); }

/* The outer size, with the frame: the window manager tells how wide that is. */
static void put_window(Window w, Rect r) {
	unsigned long n = 0;
	long *f = x_prop(w, atoms[A_FRAME], XA_CARDINAL, &n);
	int side = f && n == 4 ? f[0] + f[1] : 0, top = f && n == 4 ? f[2] + f[3] : 0;
	XEvent e = { .xclient = { .type = ClientMessage, .window = w, .message_type = atoms[A_MOVE], .format = 32,
		.data.l = { NorthWestGravity | 0xf << 8 | 2 << 12, r.x, r.y, r.w - side, r.h - top } } };
	if (f) XFree(f);
	XSendEvent(dpy, root, False, SubstructureNotifyMask | SubstructureRedirectMask, &e);
}
static void keep_place(Window w) {
	Window c;
	int x, y;
	unsigned wd, h, b, d;
	unsigned long n = 0;
	for (int i = 0; i < nold; i++) if (old[i].id == w) return;
	if (!XGetGeometry(dpy, w, &c, &x, &y, &wd, &h, &b, &d) || !XTranslateCoordinates(dpy, w, root, 0, 0, &x, &y, &c)) return;
	long *f = x_prop(w, atoms[A_FRAME], XA_CARDINAL, &n);
	if (f && n == 4) x -= f[0], y -= f[2], wd += f[0] + f[1], h += f[2] + f[3];
	if (f) XFree(f);
	if (nold == 16) memmove(old, old + 1, --nold * sizeof *old);
	old[nold].id = w, old[nold].x = x, old[nold].y = y, old[nold].w = wd, old[nold].h = h, nold++;
}
static int give_back(Window w) {
	for (int i = 0; i < nold; i++) {
		if (old[i].id != w) continue;
		put_window(w, (Rect){ old[i].x, old[i].y, old[i].w, old[i].h });
		memmove(old + i, old + i + 1, (--nold - i) * sizeof *old);
		return 1;
	}
	return 0;
}
static void tile(Window w, int side) {
	if (!w) return;
	if (side == FULL) return set_maxed(w, 1);
	keep_place(w);
	set_maxed(w, 0);
	put_window(w, room(side));
}
/* A line around the place that the window will get. */
static void show_target(int side) {
	if (side == target) return;
	target = side;
	for (int i = 0; i < 4; i++) {
		if (!lines[i]) {
			XSetWindowAttributes a = { .override_redirect = True, .background_pixel = look.accent & 0xffffff };
			lines[i] = XCreateWindow(dpy, root, 0, 0, 1, 1, 0, CopyFromParent, InputOutput, CopyFromParent, CWOverrideRedirect | CWBackPixel, &a);
		}
		if (!side) { XUnmapWindow(dpy, lines[i]); continue; }
		Rect r = room(side);
		int t = S(3);
		XMoveResizeWindow(dpy, lines[i], i == 1 ? r.x + r.w - t : r.x, i == 3 ? r.y + r.h - t : r.y, i < 2 ? t : r.w, i < 2 ? r.h : t);
		XMapRaised(dpy, lines[i]);
	}
}
/* A window has another place. */
void keys_moved(const XConfigureEvent *e) {
	if (e->window != focused) return;
	if (!moving) moving = 1, moved = e->window, first_w = e->width, first_h = e->height, resized = 0;
	/* A border that is dragged to the edge of the screen is no half. */
	if (e->width != first_w || e->height != first_h) resized = 1;
}
int keys_moving(void) { return moving; }
void keys_look(void) {
	Window a, b;
	int x, y, i, j;
	unsigned mask = 0;
	if (!moving) return;
	XQueryPointer(dpy, root, &a, &b, &x, &y, &i, &j, &mask);
	int side = resized ? 0 : x <= 0 ? LEFT : x >= sw - 1 ? RIGHT : y <= 0 ? FULL : 0;
	if (mask & Button1Mask) return show_target(side);
	moving = 0;
	if (target) tile(moved, target);
	show_target(0);
}
static void combine(KeySym k) {
	Window w = focused;
	if (k >= XK_1 && k <= XK_9) return bar_pick(k - XK_1);
	switch (k) {
	case XK_Left: return tile(w, LEFT);
	case XK_Right: return tile(w, RIGHT);
	case XK_Up: return tile(w, FULL);
	case XK_Down:
		if (tasks_is_maxed(w)) set_maxed(w, 0);
		else if (!give_back(w) && w) window_minimise(w);
		return;
	case XK_e: return app_run("pcmanfm");
	case XK_i: return app_run("web-desktop-shell settings");
	case XK_r: case XK_s: case XK_q: return menu_toggle();
	case XK_d: case XK_m: return bar_peek();
	}
}
int keys_event(XEvent *e) {
	if (e->type != KeyPress && e->type != KeyRelease) return 0;
	KeySym k = XLookupKeysym(&e->xkey, 0);
	int super = k == XK_Super_L || k == XK_Super_R;
	if (super && e->type == KeyPress) {
		down = 1, used = 0;
	} else if (super) {
		int alone = down && !used;
		down = 0;
		if (alone) menu_toggle();
	} else if (down && e->type == KeyPress) {
		used = 1;
		combine(k);
	}
	return 1;
}
