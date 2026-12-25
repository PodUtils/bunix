/* SPDX-License-Identifier: 0BSD */
/* A small menu: what a right click opens. */
#include "look.h"
#include <X11/keysym.h>
#include <string.h>

enum { MARGIN = 20 };
static Win *win;
static Item items[16];
static int count, hot = -1;
static void (*done)(int);

static int row_h(int i) { return items[i].text ? S(32) : S(9); }
static Rect box(void) { return (Rect){ S(MARGIN), S(MARGIN), win->w - 2 * S(MARGIN), win->h - 2 * S(MARGIN) }; }
static Rect row(int n) {
	Rect b = box();
	int y = b.y + S(5);
	for (int i = 0; i < n; i++) y += row_h(i);
	return (Rect){ b.x + S(5), y, b.w - S(10), row_h(n) };
}
static void paint(int i) {
	Rect r = row(i);
	draw_fill(&win->c, r, look.menu);
	if (!items[i].text) {
		draw_fill(&win->c, (Rect){ r.x, r.y + r.h / 2, r.w, 1 }, look.menu_line);
	} else {
		if (i == hot) draw_round(&win->c, r, S(look.radius) / 2, look.hover);
		Icon ic = items[i].icon ? icon_get(items[i].icon, S(16)) : (Icon){ 0 };
		if (ic.px && !strncmp(items[i].icon, "s-", 2)) draw_tint(&win->c, ic.px, ic.w, ic.h, r.x + S(10), r.y + (r.h - ic.h) / 2, look.text);
		else if (ic.px) draw_image(&win->c, ic.px, ic.w, ic.h, r.x + S(10), r.y + (r.h - ic.h) / 2);
		text_draw(&win->c, REGULAR, S(14), r.x + S(36), r.y + r.h / 2, r.w - S(44), look.text, items[i].text);
	}
	win_put(win, r);
}
static void heat(int i) {
	int old = hot;
	if (i == hot) return;
	hot = i;
	if (old >= 0) paint(old);
	if (hot >= 0) paint(hot);
}
void list_close(void) {
	if (!list_is_open()) return;
	win_hide(win);
	x_ungrab();
}
int list_is_open(void) { return win && win->shown; }
static void choose(int i) {
	int id = items[i].id;
	list_close();
	XFlush(dpy);
	done(id);
}
static void event(Win *w, XEvent *e) {
	int at = -1;
	if (e->type == Expose) return win_put(w, (Rect){ e->xexpose.x, e->xexpose.y, e->xexpose.width, e->xexpose.height });
	if (e->type == KeyPress) {
		KeySym k = XLookupKeysym(&e->xkey, 0);
		if (k == XK_Escape) list_close();
		else if (k == XK_Return && hot >= 0) choose(hot);
		else if (k == XK_Down || k == XK_Up) {
			int step = k == XK_Down ? 1 : count - 1, i = hot < 0 ? (step == 1 ? count - 1 : 0) : hot;
			do i = (i + step) % count; while (!items[i].text);
			heat(i);
		}
		return;
	}
	int x = e->type == MotionNotify ? e->xmotion.x : e->xbutton.x, y = e->type == MotionNotify ? e->xmotion.y : e->xbutton.y;
	if (e->type != MotionNotify && e->type != ButtonPress && e->type != ButtonRelease) return;
	for (int i = 0; i < count; i++) if (items[i].text && in_rect(row(i), x, y)) at = i;
	if (e->type == MotionNotify) heat(at);
	else if (e->type == ButtonPress && !in_rect(box(), x, y)) list_close();
	else if (e->type == ButtonRelease && at >= 0 && at == hot) choose(at);
}
/* Opens at (x, y), and to the top if `up`. `then` gets the id of the choice. */
void list_open(const Item *from, int n, int x, int y, int up, void (*then)(int)) {
	int w = S(180), h = S(10);
	list_close();
	count = n > 16 ? 16 : n, done = then, hot = -1;
	memcpy(items, from, count * sizeof *items);
	for (int i = 0; i < count; i++) {
		int t = items[i].text ? text_width(REGULAR, S(14), items[i].text) + S(64) : 0;
		if (t > w) w = t > S(420) ? S(420) : t;
		h += row_h(i);
	}
	if (up) y -= h;
	if (x + w > sw - S(4)) x = sw - S(4) - w;
	if (x < S(4)) x = S(4);
	if (y + h > sh - S(4)) y = sh - S(4) - h;
	if (!win) win = win_new(0, 0, 10, 10, 1, event);
	win_place(win, x - S(MARGIN), y - S(MARGIN), w + 2 * S(MARGIN), h + 2 * S(MARGIN));
	win_below(win);
	Rect b = box();
	draw_shadow(&win->c, b, S(look.menu_radius), S(16), S(4), look.dark ? 110 : 60);
	draw_round(&win->c, b, S(look.menu_radius), look.menu);
	draw_ring(&win->c, b, S(look.menu_radius), look.menu_line);
	win_show(win);
	for (int i = 0; i < count; i++) paint(i);
	x_grab(win);
}
