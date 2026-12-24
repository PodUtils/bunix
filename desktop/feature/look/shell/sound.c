/* SPDX-License-Identifier: 0BSD */
/* The volume: a click on the sign opens a slider, the wheel on the sign turns
 * it louder or quieter. The page makes the sound louder or quieter itself, so
 * it costs nothing in here; the agent of the desktop tells it. */
#include "own.h"
#include "look.h"
#include <stdio.h>
#include <stdlib.h>

enum { MARGIN = 20 };
static Win *win;
static int level = 100, before = 100, drag;

static Rect box(void) { return (Rect){ S(MARGIN), S(MARGIN), win->w - 2 * S(MARGIN), win->h - 2 * S(MARGIN) }; }
static Rect sign(void) { Rect b = box(); return (Rect){ b.x + S(8), b.y + S(8), b.h - S(16), b.h - S(16) }; }
static Rect track(void) { Rect b = box(); return (Rect){ b.x + S(62), b.y + b.h / 2 - S(2), b.w - S(62) - S(58), S(4) }; }
const char *sound_icon(void) { return !level ? "s-muted" : level < 50 ? "s-quiet" : "s-volume"; }
static void draw(void) {
	Rect b = box(), t = track(), s = sign();
	char number[8];
	int x = t.x + t.w * level / 100, d = S(18);
	draw_round(&win->c, b, S(look.menu_radius), look.menu), draw_ring(&win->c, b, S(look.menu_radius), look.menu_line);
	draw_icon(&win->c, sound_icon(), S(20), s.x + (s.w - S(20)) / 2, s.y + s.h / 2, look.text);
	draw_round(&win->c, t, S(2), look.press);
	draw_round(&win->c, (Rect){ t.x, t.y, x - t.x, t.h }, S(2), look.accent);
	draw_round(&win->c, (Rect){ x - d / 2, b.y + b.h / 2 - d / 2, d, d }, d / 2, look.accent);
	snprintf(number, sizeof number, "%d", level);
	text_draw(&win->c, REGULAR, S(14), b.x + b.w - S(16) - text_width(REGULAR, S(14), number), b.y + b.h / 2, 0, look.text, number);
	win_put(win, b);
}
static void tell(void) {
	char line[80];
	snprintf(line, sizeof line, "/usr/lib/podos/web-desktop-agent volume %d >/dev/null 2>&1", level);
	app_run(line);
}
/* `keep`: the finger is off, so this is the choice for the next time too. */
static void set(int to, int keep) {
	int old = level;
	char number[8];
	level = to < 0 ? 0 : to > 100 ? 100 : to;
	if (level != old) tell(), bar_draw();
	if (win && win->shown) draw();
	if (!keep) return;
	snprintf(number, sizeof number, "%d", level);
	own_load(), own_set("volume", number);
}
void sound_wheel(int up) { set((level + (up ? 5 : -5)) / 5 * 5, 1); }
int sound_is_open(void) { return win && win->shown; }
void sound_close(void) {
	if (!sound_is_open()) return;
	drag = 0;
	win_hide(win);
	x_ungrab();
}
static void event(Win *w, XEvent *e) {
	int x = e->xbutton.x, y = e->xbutton.y;
	Rect t = track(), wide = { t.x - S(10), box().y, t.w + S(20), box().h };
	if (e->type == Expose) return win_put(w, (Rect){ e->xexpose.x, e->xexpose.y, e->xexpose.width, e->xexpose.height });
	if (e->type == KeyPress) return sound_close();
	if (e->type == ButtonPress && (e->xbutton.button == 4 || e->xbutton.button == 5)) return sound_wheel(e->xbutton.button == 4);
	if (e->type == ButtonPress && !in_rect(box(), x, y)) return sound_close();
	if (e->type == ButtonPress && in_rect(sign(), x, y)) {
		if (level) before = level;
		return set(level ? 0 : before, 1);
	}
	if (e->type == ButtonPress && in_rect(wide, x, y)) drag = 1;
	/* In steps of 5: each step is one message to the page. */
	if (drag && (e->type == ButtonPress || e->type == MotionNotify)) set(((x - t.x) * 100 / t.w + 2) / 5 * 5, 0);
	if (e->type == ButtonRelease && drag) drag = 0, set(level, 1);
}
/* Above the place r of the sign. */
void sound_toggle(Rect r) {
	if (sound_is_open()) return sound_close();
	int w = S(290), h = S(56), m = S(MARGIN), x = r.x + r.w / 2 - w / 2;
	if (x + w > sw - S(8)) x = sw - S(8) - w;
	if (!win) win = win_new(0, 0, 10, 10, 1, event);
	win_place(win, x - m, r.y - S(8) - h - m, w + 2 * m, h + 2 * m);
	win_below(win);
	draw_shadow(&win->c, box(), S(look.menu_radius), S(16), S(4), look.dark ? 110 : 60);
	win_show(win);
	draw();
	x_grab(win);
}
void sound_open(void) {
	own_load();
	level = atoi(own_get("volume", "100"));
	if (level < 0 || level > 100) level = 100;
	if (level != 100) tell();
}
