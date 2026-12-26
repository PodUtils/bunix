/* SPDX-License-Identifier: 0BSD */
/* The note at the very first start: two or three things, and never again after it. */
#include "own.h"
#include "look.h"
#include <X11/Xatom.h>

static Win *win;
static int hot, nlines;
static const struct { const char *icon, *title, *text; } lines[] = {
	{ "start-round", "Everything starts here", "Click the first button in the dock for all programs and settings." },
	{ "s-moon", "Done for today?", "Just close the tab. Your files and open programs are kept." },
	/* Only when there is one. */
	{ "folder-pc", "Your Windows files", "Open \"PC folders\" to see the folders you share with Linux." },
};
enum { MARGIN = 28 };

static Rect box(void) { return (Rect){ S(MARGIN), S(MARGIN), win->w - 2 * S(MARGIN), win->h - 2 * S(MARGIN) }; }
static Rect button(void) { Rect b = box(); return (Rect){ b.x + b.w - S(24) - S(104), b.y + b.h - S(60), S(104), S(38) }; }
static void draw(void) {
	Rect b = box(), k = button();
	draw_round(&win->c, b, S(look.menu_radius), look.menu), draw_ring(&win->c, b, S(look.menu_radius), look.menu_line);
	text_draw(&win->c, BOLD, S(22), b.x + S(26), b.y + S(38), 0, look.text, "Welcome to your Linux");
	for (int i = 0; i < nlines; i++) {
		int y = b.y + S(92) + i * S(64), sign = lines[i].icon[0] == 's' && lines[i].icon[1] == '-';
		draw_icon(&win->c, lines[i].icon, S(sign ? 20 : 36), b.x + S(sign ? 34 : 26), y, sign ? look.text : 0);
		text_draw(&win->c, BOLD, S(15), b.x + S(78), y - S(10), 0, look.text, lines[i].title);
		text_draw(&win->c, REGULAR, S(14), b.x + S(78), y + S(11), b.w - S(100), look.dim, lines[i].text);
	}
	draw_round(&win->c, k, S(look.radius), look.accent);
	if (hot) draw_round(&win->c, k, S(look.radius), 0x20ffffff);
	text_draw(&win->c, BOLD, S(15), k.x + (k.w - text_width(BOLD, S(15), "Got it")) / 2, k.y + k.h / 2, 0, look.on_accent, "Got it");
	win_put(win, (Rect){ 0, 0, win->w, win->h });
}
static void event(Win *w, XEvent *e) {
	if (e->type == Expose) return win_put(w, (Rect){ e->xexpose.x, e->xexpose.y, e->xexpose.width, e->xexpose.height });
	if (e->type != MotionNotify && e->type != ButtonPress) return;
	int over = in_rect(button(), e->xbutton.x, e->xbutton.y);
	if (over != hot) hot = over, draw();
	if (e->type == ButtonPress && over) own_set("welcome", "0"), win_hide(w), XDeleteProperty(dpy, root, XInternAtom(dpy, "_BUNIX_NOTE", False));
}
void note_size(void) {
	if (!win || !win->shown) return;
	int x = (sw - win->w) / 2, y = (bar_start().y - win->h) / 2;
	win_place(win, x, y, win->w, win->h);
	/* Only the visible part of the window has wallpaper behind it. */
	int left = x < 0 ? 0 : x, top = y < 0 ? 0 : y;
	int right = x + win->w < sw ? x + win->w : sw;
	int bottom = y + win->h < sh ? y + win->h : sh;
	desk_wall(&win->c, (Rect){ left, top, right - left, bottom - top }, left - x, top - y);
	draw_shadow(&win->c, box(), S(look.menu_radius), S(24), S(8), look.dark ? 110 : 56);
	draw();
	/* For "where note". */
	long at[4] = { win->x + button().x, win->y + button().y, button().w, button().h };
	XChangeProperty(dpy, root, XInternAtom(dpy, "_BUNIX_NOTE", False), XA_CARDINAL, 32, PropModeReplace, (unsigned char *)at, 4);
}
void note_open(void) {
	nlines = 2 + pc_shared();
	int w = S(520) + 2 * S(MARGIN), h = S(138 + nlines * 64) + 2 * S(MARGIN);
	own_load();
	if (*own_get("welcome", "1") == '0' || sh < h + S(60)) return;
	win = win_new((sw - w) / 2, (bar_start().y - h) / 2, w, h, 1, event);
	win_show(win);
	note_size();
}
