/* SPDX-License-Identifier: 0BSD */
/* The window "Settings": at the left the subjects, at the right the choices of
 * one of them. Each choice works at once; there is no "Apply" and no "OK". A
 * page is a table of choices (pages.c); this file draws it and hears it. */
#include "settings.h"
#include "own.h"
#include <X11/Xatom.h>
#include <X11/keysym.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum { SIDE = 200, PAD = 28, ROW = 44, MAX_SPOTS = 96 };
static Win *win;
static int page, hot = -1, nspots, scroll, full, closing;
static struct { Rect r; int nav, group, choice; } spots[MAX_SPOTS];

static void text(int face, int px, int x, int y, int max, u32 colour, const char *s) { text_draw(&win->c, face, S(px), x, y, max, colour, s); }
static int spot(Rect r, int nav, int group, int choice) {
	if (nspots == MAX_SPOTS) return 0;
	spots[nspots].r = r, spots[nspots].nav = nav, spots[nspots].group = group, spots[nspots].choice = choice;
	return nspots++ == hot;
}
static int is_chosen(const Group *g, int i) { return !strcmp(own_get(g->key, g->otherwise), g->choices[i].value); }

/* A card with a picture: for what one has to see. */
static void draw_card(const Group *g, int gi, int i, Rect r) {
	const Choice *c = &g->choices[i];
	int chosen = is_chosen(g, i), over = spot(r, 0, gi, i), foot = S(34);
	Rect in = { r.x + 1, r.y + 1, r.w - 2, r.h - 2 }, pic = { r.x + S(6), r.y + S(6), r.w - S(12), r.h - foot - S(6) };
	draw_round(&win->c, in, S(6), over ? look.hover : look.menu);
	page_picture(&win->c, g, i, pic);
	text(chosen ? BOLD : REGULAR, 14, r.x + S(chosen ? 32 : 12), r.y + r.h - foot / 2, r.w - S(40), look.text, c->text);
	if (chosen) draw_icon(&win->c, "s-check", S(18), r.x + S(10), r.y + r.h - foot / 2, look.accent);
	draw_ring(&win->c, r, S(7), chosen ? look.accent : look.menu_line);
	if (chosen) draw_ring(&win->c, in, S(6), look.accent);
}
/* A line with a round mark: for what a word can say. */
static void draw_line(const Group *g, int gi, int i, Rect r) {
	const Choice *c = &g->choices[i];
	int chosen = is_chosen(g, i), y = r.y + r.h / 2, d = S(18);
	if (spot(r, 0, gi, i)) draw_round(&win->c, r, S(look.radius), look.hover);
	Rect dot = { r.x + S(10), y - d / 2, d, d };
	draw_round(&win->c, dot, d / 2, chosen ? look.accent : look.field);
	draw_ring(&win->c, dot, d / 2, chosen ? look.accent : look.dim);
	if (chosen) draw_round(&win->c, (Rect){ dot.x + d / 2 - S(4), y - S(4), S(8), S(8) }, S(4), look.on_accent);
	text(REGULAR, 15, r.x + S(40), y, r.w - S(48), look.text, c->text);
}
static int draw_group(int gi, const Group *g, Rect r) {
	int y = r.y, n = g->n;
	text(BOLD, 15, r.x, y + S(12), 0, look.text, g->title);
	y += S(28);
	if (g->about) text(REGULAR, 13, r.x, y + S(8), r.w, look.dim, g->about), y += S(24);
	y += S(4);
	int cols = g->cards ? g->cards : g->lines ? g->lines : 1, gap = S(g->cards ? 12 : 4), w = (r.w - (cols - 1) * gap) / cols;
	int h = g->cards ? w * g->high / 100 + S(40) : S(38);
	for (int i = 0; i < n; i++) {
		Rect c = { r.x + i % cols * (w + gap), y + i / cols * (h + gap), w, h };
		if (c.y > win->h || c.y + c.h < 0) continue;
		g->cards ? draw_card(g, gi, i, c) : draw_line(g, gi, i, c);
	}
	return y + (n + cols - 1) / cols * (h + gap) + S(18);
}
static void draw(void) {
	Rect side = { 0, 0, S(SIDE), win->h }, body = { side.w, 0, win->w - side.w, win->h };
	const Page *p = &pages[page];
	nspots = 0;
	draw_fill(&win->c, body, look.menu);
	Rect r = { body.x + S(PAD), S(24) - scroll, body.w - 2 * S(PAD), 0 };
	text(BOLD, 24, r.x, r.y + S(12), 0, look.text, p->title);
	r.y += S(44);
	for (int i = 0; i < p->n; i++) r.y = draw_group(i, &p->groups[i], r);
	if (p->note) text(REGULAR, 13, r.x, r.y + S(4), r.w, look.dim, p->note), r.y += S(28);
	full = r.y + scroll;
	if (full > win->h) {
		int h = win->h * win->h / full, y = (win->h - h) * scroll / (full - win->h);
		draw_round(&win->c, (Rect){ win->w - S(9), y + S(2), S(5), h - S(4) }, S(2), look.dim);
	}
	draw_fill(&win->c, side, look.side);
	draw_fill(&win->c, (Rect){ side.w - 1, 0, 1, side.h }, look.menu_line);
	for (int i = 0; i < npages; i++) {
		Rect b = { S(10), S(14) + i * S(ROW), side.w - S(20), S(ROW) - S(4) };
		if (i == page) draw_round(&win->c, b, S(look.radius), look.press), draw_fill(&win->c, (Rect){ b.x, b.y + S(8), S(3), b.h - S(16) }, look.bar_mark);
		if (spot(b, i + 1, 0, 0) && i != page) draw_round(&win->c, b, S(look.radius), look.hover);
		draw_icon(&win->c, pages[i].icon, S(20), b.x + S(14), b.y + b.h / 2, look.text);
		text(i == page ? BOLD : REGULAR, 15, b.x + S(46), b.y + b.h / 2, b.w - S(50), look.text, pages[i].title);
	}
	win_put(win, (Rect){ 0, 0, win->w, win->h });
}
static void roll(int by) {
	int most = full - win->h;
	scroll += by;
	if (scroll > most) scroll = most;
	if (scroll < 0) scroll = 0;
	draw();
}
static void choose(int i) {
	if (i < 0 || i >= nspots) return;
	if (spots[i].nav) {
		page = spots[i].nav - 1, scroll = 0, hot = -1;
		return draw();
	}
	const Group *g = &pages[page].groups[spots[i].group];
	if (page_choose(g, spots[i].choice) == 0) own_tell();
	/* The window itself is light or dark too. */
	look.dpi = x_dpi();
	conf_load(look.dir);
	draw();
}
static void key(XKeyEvent *e) {
	KeySym k = XLookupKeysym(e, 0);
	int back = k == XK_Up || (k == XK_Tab && e->state & ShiftMask);
	if (k == XK_Escape) closing = 1;
	else if (k == XK_Return || k == XK_space) choose(hot);
	else if (k == XK_Next || k == XK_Prior) roll(k == XK_Next ? S(300) : -S(300));
	else if (k == XK_Tab || k == XK_Down || k == XK_Up) hot = nspots ? (hot + (back ? nspots - 1 : 1)) % nspots : -1, draw();
}
static void event(Win *w, XEvent *e) {
	int at = -1, x = e->xbutton.x, y = e->xbutton.y;
	if (e->type == Expose) return win_put(w, (Rect){ e->xexpose.x, e->xexpose.y, e->xexpose.width, e->xexpose.height });
	if (e->type == ClientMessage) closing = 1;
	if (e->type == KeyPress) return key(&e->xkey);
	if (e->type != MotionNotify && e->type != ButtonPress && e->type != LeaveNotify) return;
	if (e->type == ButtonPress && (e->xbutton.button == 4 || e->xbutton.button == 5)) return roll(e->xbutton.button == 4 ? -S(60) : S(60));
	/* The subjects lie above what is scrolled below them. */
	for (int i = 0; i < nspots && e->type != LeaveNotify; i++) if (in_rect(spots[i].r, x, y) && (spots[i].nav || x > S(SIDE))) at = i;
	if (at != hot) hot = at, draw();
	if (e->type == ButtonPress && e->xbutton.button == 1) choose(at);
}
int settings_run(const char *first) {
	Atom del = XInternAtom(dpy, "WM_DELETE_WINDOW", False);
	XClassHint cls = { "bunix-settings", "bunix-settings" };
	int w = S(820), h = S(560), room = sh - S(130);
	own_load(), pages_open();
	for (int i = 0; i < npages; i++) if (!strcmp(first, pages[i].id)) page = i;
	if (w > sw - S(20)) w = sw - S(20);
	if (h > room) h = room;
	win = win_new((sw - w) / 2, (room - h) / 2 + S(30), w, h, 0, event);
	XSizeHints s = { .flags = PPosition | PSize | PMinSize | PMaxSize, .x = win->x, .y = win->y, .width = w, .height = h, .min_width = w, .min_height = h, .max_width = w, .max_height = h };
	XSetWMNormalHints(dpy, win->id, &s);
	XSetClassHint(dpy, win->id, &cls);
	win_icon(win, "bunix-settings");
	win_name(win, "Settings");
	XSetWMProtocols(dpy, win->id, &del, 1);
	win_show(win);
	draw();
	while (!closing) {
		XEvent e;
		XNextEvent(dpy, &e);
		while (e.type == MotionNotify && XCheckTypedWindowEvent(dpy, e.xany.window, MotionNotify, &e)) ;
		if (e.xany.window == win->id) event(win, &e);
	}
	return 0;
}
