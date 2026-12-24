/* SPDX-License-Identifier: 0BSD */
/* The start menu: a field to search, the chosen programs with what they are
 * for, the files of last time, all programs, and a row with words for files,
 * settings and the end. Its height follows its content. */
#include "recent.h"
#include "tasks.h"
#include <X11/keysym.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum { MARGIN = 28, MAX_ROWS = 256, MAX_PINS = 12, FILES_SHOWN = 6 };
enum { ALL = 1000, FILES, SETTINGS, POWER, RECENT = 2000, NONE = -1 };
enum { PAD = 20, FIELD = 40, HEAD = 40, CELL = 54, FOOT = 56 };
static Win *win;
static char words[64];
static int all, hot = NONE, first, cols, nrows, rows[MAX_ROWS], npins, pins[MAX_PINS], nfiles;
static Recent files[FILES_SHOWN];
static struct { Rect r; int id; } spots[64];
static int nspots;

static Rect box(void) { return (Rect){ S(MARGIN), S(MARGIN), win->w - 2 * S(MARGIN), win->h - 2 * S(MARGIN) }; }
int menu_is_open(void) { return win && win->shown; }

static void text(int face, int px, int x, int y, int max, u32 colour, const char *s) { text_draw(&win->c, face, S(px), x, y, max, colour, s); }
static void spot(Rect r, int id) {
	if (nspots < 64) spots[nspots].r = r, spots[nspots++].id = id;
	if (id == hot) draw_round(&win->c, r, S(look.radius), look.hover);
}
static void draw_field(Rect f) {
	int y = f.y + f.h / 2, x = f.x + S(40);
	draw_round(&win->c, f, S(look.radius), look.field);
	draw_ring(&win->c, f, S(look.radius), *words ? look.accent : look.menu_line);
	draw_icon(&win->c, "s-search", S(20), f.x + S(11), y, look.dim);
	if (*words) text(REGULAR, 15, x, y, f.w - S(52), look.text, words), x += text_width(REGULAR, S(15), words) + 1;
	else text(REGULAR, 15, x + S(4), y, f.w - S(52), look.dim, "Search for a program");
	draw_fill(&win->c, (Rect){ x, y - S(9), 1, S(18) }, look.text);
}
/* A picture and two lines: a name, and below it what it is. */
static void draw_cell(Rect r, int id, const char *icon, const char *name, const char *about) {
	int x = r.x + S(52), w = r.w - S(58), y = r.y + r.h / 2;
	spot(r, id);
	draw_icon(&win->c, icon, S(32), r.x + S(10), y, 0);
	text(REGULAR, 14, x, y - S(8), w, look.text, name);
	text(REGULAR, 12, x, y + S(10), w, look.dim, about);
}
static void draw_app(Rect r, int i) { draw_cell(r, i, apps[i].icon, apps[i].name, apps[i].about); }

/* All programs, or what the search found, in columns, with a bar to scroll. */
static void draw_rows(Rect r) {
	int h = S(CELL), n = *words ? 1 : cols, lines = (nrows + n - 1) / n, fit = r.h / h, w = (r.w - S(lines > fit ? 12 : 0)) / n;
	if (first > lines - fit) first = lines - fit;
	if (first < 0) first = 0;
	for (int i = 0; i < fit * n && first * n + i < nrows; i++) draw_app((Rect){ r.x + i % n * w, r.y + i / n * h, w, h }, rows[first * n + i]);
	if (lines > fit) {
		int bar = fit * h * fit / lines, y = r.y + (fit * h - bar) * first / (lines - fit);
		draw_round(&win->c, (Rect){ r.x + r.w - S(6), y, S(5), bar }, S(2), look.dim);
	}
	if (!nrows) text(REGULAR, 14, r.x + S(10), r.y + S(20), r.w - S(20), look.dim, "No program has this name. In Settings you can add programs.");
}
static void button(Rect r, int id, const char *icon, const char *word, int after) {
	int y = r.y + r.h / 2;
	spot(r, id);
	if (icon) draw_icon(&win->c, icon, S(18), after ? r.x + r.w - S(26) : r.x + S(10), y, look.text);
	text(REGULAR, 14, r.x + S(icon && !after ? 36 : 12), y, 0, look.text, word);
}
static int button_w(const char *word) { return text_width(REGULAR, S(14), word) + S(48); }
static void draw_head(Rect r, const char *title, const char *more) {
	int y = r.y + r.h / 2, w = button_w(more);
	text(BOLD, 14, r.x + S(10), y, 0, look.text, title);
	button((Rect){ r.x + r.w - w, y - S(16), w, S(32) }, ALL, all ? "s-left" : "s-right", more, !all);
}
static void draw_foot(Rect r) {
	static const struct { const char *icon, *word; int id; } buttons[] = { { "s-power", "Turn off", POWER }, { "s-settings", "Settings", SETTINGS }, { "s-folder", "Files", FILES } };
	int y = r.y + r.h / 2, x = r.x + r.w - S(PAD) + S(8);
	Rect b = box();
	draw_clip(&r);
	draw_round(&win->c, (Rect){ b.x + 1, b.y + 1, b.w - 2, b.h - 2 }, S(look.menu_radius) - 1, look.side);
	draw_clip(NULL);
	draw_fill(&win->c, (Rect){ r.x, r.y, r.w, 1 }, look.menu_line);
	for (int i = 0; i < 3; i++) {
		int w = button_w(buttons[i].word);
		x -= w;
		button((Rect){ x, y - S(18), w, S(36) }, buttons[i].id, buttons[i].icon, buttons[i].word, 0);
	}
	draw_icon(&win->c, "s-user", S(20), r.x + S(PAD) + S(10), y, look.dim);
	text(REGULAR, 14, r.x + S(PAD) + S(40), y, x - r.x - S(PAD) - S(48), look.text, look.user);
}
static void draw(void) {
	Rect b = box(), foot = { b.x + 1, b.y + b.h - S(FOOT) - 1, b.w - 2, S(FOOT) };
	Rect f = { b.x + S(PAD), b.y + S(PAD), b.w - 2 * S(PAD), S(FIELD) }, head = { f.x, f.y + f.h + S(8), f.w, S(HEAD) };
	Rect body = { f.x, head.y + head.h, f.w, foot.y - head.y - head.h - S(8) };
	nspots = 0;
	draw_round(&win->c, b, S(look.menu_radius), look.menu);
	draw_ring(&win->c, b, S(look.menu_radius), look.menu_line);
	draw_field(f);
	if (*words) {
		text(BOLD, 14, head.x + S(10), head.y + head.h / 2, 0, look.text, "Best matches");
		draw_rows(body);
	} else if (all) {
		draw_head(head, "All programs", "Back");
		draw_rows(body);
	} else {
		int w = body.w / cols, y = body.y + (npins + cols - 1) / cols * S(CELL);
		draw_head(head, "Programs", "All programs");
		for (int i = 0; i < npins; i++) draw_app((Rect){ body.x + i % cols * w, body.y + i / cols * S(CELL), w, S(CELL) }, pins[i]);
		if (nfiles) text(BOLD, 14, body.x + S(10), y + S(HEAD) / 2 + S(2), 0, look.text, "Recent files");
		for (int i = 0; i < nfiles; i++) draw_cell((Rect){ body.x + i % cols * w, y + S(HEAD) + i / cols * S(CELL), w, S(CELL) }, RECENT + i, files[i].icon, files[i].name, files[i].place);
	}
	draw_foot(foot);
	win_put(win, b);
}
static void fill(void) {
	first = nrows = 0, hot = NONE;
	if (*words) nrows = apps_search(words, rows, 40), hot = nrows ? rows[0] : NONE;
	else for (int i = 0; all && i < napps && i < MAX_ROWS; i++) rows[nrows++] = i;
}
static void on_power(int id) {
	if (id == 1) app_run("web-desktop-agent settings");
	if (id == 2) app_run("systemctl --user stop web-desktop.target");
}
static void open_file(const char *path) {
	char line[1100], *to = line + sprintf(line, "xdg-open '");
	for (; *path && to < line + sizeof line - 8; path++) {
		if (*path == '\'') to += sprintf(to, "'\\''");
		else *to++ = *path;
	}
	strcpy(to, "'");
	app_run(line);
}
static void choose(int id) {
	static const Item items[] = { { "Close the desktop", "s-power", 2 }, { "Keep it for later: just close the tab", "s-moon", 0 } };
	if (id == NONE) return;
	if (id == ALL) return all = !all, fill(), draw();
	int x = win->x + win->w - S(MARGIN) - S(280), y = win->y + win->h - S(MARGIN) - S(FOOT);
	menu_close();
	if (id == POWER) list_open(items, 2, x, y, 1, on_power);
	else if (id == FILES) app_run("pcmanfm");
	else if (id == SETTINGS) app_run("web-desktop-shell settings");
	else if (id >= RECENT) open_file(files[id - RECENT].path);
	else app_run(apps[id].exec);
}
/* The arrow keys go through what is on the screen, by its place. */
static void step(int dx, int dy) {
	int at = -1, best = -1, way = 1 << 30;
	for (int i = 0; i < nspots; i++) if (spots[i].id == hot) at = i;
	Rect a = at < 0 ? (Rect){ win->w / 3, dy < 0 ? win->h : 0, 0, 0 } : spots[at].r;
	for (int i = 0; i < nspots; i++) {
		Rect b = spots[i].r;
		int x = b.x + b.w / 2 - a.x - a.w / 2, y = b.y + b.h / 2 - a.y - a.h / 2, on = dx ? x * dx : y * dy, off = abs(dx ? y : x);
		if (on > S(8) && on + 3 * off < way) way = on + 3 * off, best = i;
	}
	if (best >= 0 && (spots[best].id != ALL || !nrows)) hot = spots[best].id;
	else if (nrows && dy) first += dy;
	draw();
}
static void key(XKeyEvent *e) {
	char s[8] = "";
	KeySym k;
	int n = XLookupString(e, s, sizeof s - 1, &k, NULL);
	size_t len = strlen(words);
	if (k == XK_Escape || k == XK_Super_L) {
		if (!*words || k == XK_Super_L) return menu_close();
		*words = 0;
	} else if (k == XK_Return || k == XK_KP_Enter) {
		return choose(hot);
	} else if (k == XK_Down || k == XK_Up || k == XK_Left || k == XK_Right) {
		return step((k == XK_Right) - (k == XK_Left), (k == XK_Down) - (k == XK_Up));
	} else if (k == XK_BackSpace && len) {
		words[len - 1] = 0;
	} else if (n == 1 && s[0] >= ' ' && s[0] < 127 && len < sizeof words - 1) {
		words[len] = s[0], words[len + 1] = 0;
	} else {
		return;
	}
	fill(), draw();
}
static void event(Win *w, XEvent *e) {
	int at = NONE, x = e->xbutton.x, y = e->xbutton.y;
	if (e->type == Expose) return win_put(w, (Rect){ e->xexpose.x, e->xexpose.y, e->xexpose.width, e->xexpose.height });
	if (e->type == KeyPress) return key(&e->xkey);
	if (e->type != MotionNotify && e->type != ButtonPress && e->type != ButtonRelease) return;
	if (e->type == ButtonPress && !in_rect(box(), x, y)) return menu_close();
	if (e->type == ButtonPress && (e->xbutton.button == 4 || e->xbutton.button == 5)) {
		first += e->xbutton.button == 4 ? -1 : 1;
		return draw();
	}
	for (int i = 0; i < nspots; i++) if (in_rect(spots[i].r, x, y)) at = spots[i].id;
	if (at != hot && (at != NONE || !*words)) hot = at, draw();
	if (e->type == ButtonRelease && e->xbutton.button == 1) choose(at);
}
void menu_close(void) {
	if (!menu_is_open()) return;
	win_hide(win);
	x_ungrab();
	bar_draw();
}
static void read_pins(void) {
	char names[sizeof look.start], *p = names, *id;
	snprintf(names, sizeof names, "%s", look.start);
	for (npins = 0; (id = strsep(&p, " ")) && npins < MAX_PINS;) {
		int i = *id ? app_find(id) : -1;
		if (i >= 0) pins[npins++] = i;
	}
}
void menu_toggle(void) {
	if (menu_is_open()) return menu_close();
	list_close();
	Rect s = bar_start();
	int gap = S(8), m = S(MARGIN), room = s.y - 2 * gap, w = S(660);
	if (w > sw - 2 * gap) w = sw - 2 * gap;
	cols = w >= S(600) ? 3 : 2;
	read_pins();
	nfiles = recent_read(files, FILES_SHOWN);
	int fixed = S(PAD) + S(FIELD) + S(8) + S(HEAD) + S(8) + S(FOOT) + 1, h = fixed + (npins + cols - 1) / cols * S(CELL);
	/* The files come only if there is room for them. */
	while (nfiles && h + S(HEAD) + (nfiles + cols - 1) / cols * S(CELL) > room) nfiles -= nfiles > cols ? nfiles - cols : nfiles;
	if (nfiles) h += S(HEAD) + (nfiles + cols - 1) / cols * S(CELL);
	if (h < fixed + 5 * S(CELL)) h = fixed + 5 * S(CELL);
	if (h > room) h = room;
	int x = look.centre ? (sw - w) / 2 : gap;
	*words = 0, all = 0;
	if (!win) win = win_new(0, 0, 10, 10, 1, event);
	win_place(win, x - m, s.y - gap - h - m, w + 2 * m, h + 2 * m);
	win_below(win);
	draw_shadow(&win->c, box(), S(look.menu_radius), S(24), S(8), look.dark ? 110 : 56);
	fill();
	win_show(win);
	draw();
	bar_draw();
	x_grab(win);
}
