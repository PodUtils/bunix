/* SPDX-License-Identifier: 0BSD */
/* The taskbar: start, programs, sound, clock, and the corner that shows the
 * desktop. It has two forms. The island floats: a dock in the middle and a
 * small one for sound and clock at the right. While a window fills the screen
 * the island becomes a full bar in the same place, so no picture has to move
 * and no strip of the wallpaper stays below the window. */
#include "own.h"
#include "tasks.h"
#include <X11/Xatom.h>
#include <stdio.h>
#include <string.h>
#include <time.h>

enum { PEEK = -5, CLOCK, SOUND, START, NONE };
static const char START_WORD[] = "Start";
static Win *win;
static Rect r_start, r_task[MAX_TASKS], r_tray, r_sound, r_clock, r_peek, r_dock, r_side;
static int hot = NONE, asked, floats;
static char now[32], today[48];

static Rect place(int id) {
	return id == START ? r_start : id == SOUND ? r_sound : id == CLOCK ? r_clock : id == PEEK ? r_peek : id >= 0 && id < ntasks ? r_task[id] : (Rect){ 0 };
}
Rect bar_start(void) { return (Rect){ win->x + r_start.x, win->y, r_start.w, win->h }; }
static int gap(void) { return look.island ? S(6) : 0; } /* below the island */
static int is_named(const Task *t) { return look.labels && t->n; }

static void measure(void) {
	int h = win->h - gap(), small = look.island ? h - S(2) : S(46), named = 0, middle = look.centre, pad = look.island ? S(5) : 0;
	int clock = text_width(REGULAR, S(12), today), time = text_width(BOLD, S(13), now);
	if (time > clock) clock = time;
	r_peek = look.island ? (Rect){ 0 } : (Rect){ sw - S(10), 0, S(10), h };
	r_clock = (Rect){ (look.island ? sw - S(20) : r_peek.x) - clock - S(20), 0, clock + S(20), h };
	r_sound = (Rect){ r_clock.x - S(40), 0, S(40), h };
	r_tray = (Rect){ r_sound.x - tray_count() * S(28), 0, tray_count() * S(28), h };
	r_side = (Rect){ r_tray.x - S(8), 0, r_clock.x + r_clock.w + S(12) - r_tray.x, h };
	int start = look.word ? S(24) + text_width(BOLD, S(14), START_WORD) + S(34) : small, room = r_side.x - S(8) - start - 2 * pad, wide = S(172);
	for (int i = 0; i < ntasks; i++) named += is_named(&tasks[i]);
	/* Names get shorter, then they go, then all buttons get smaller. */
	if (named && ntasks * small + named * (wide - small) > room) wide = small + (room - ntasks * small) / named;
	if (wide < S(92)) wide = small;
	if (ntasks && ntasks * small > room) small = wide = room / ntasks;
	int all = start + ntasks * small + named * (wide - small), x = middle ? (sw - all) / 2 : pad;
	if (x + all > r_side.x - S(8)) x = r_side.x - S(8) - all;
	if (x < pad) x = pad;
	r_dock = (Rect){ x - pad, 0, all + 2 * pad, h };
	r_start = (Rect){ x, 0, start, h };
	x += start;
	for (int i = 0; i < ntasks; i++) r_task[i] = (Rect){ x, 0, is_named(&tasks[i]) ? wide : small, h }, x += r_task[i].w;
}
static void pill(Rect r) {
	draw_round(&win->c, r, r.h / 2, look.bar);
	draw_ring(&win->c, r, r.h / 2, look.bar_line);
}
/* What lies below the buttons, for the part r of the bar. */
static void ground(Rect r) {
	Icon hem = look.hem ? icon_get("hem", S(3)) : (Icon){ 0 };
	if (floats) {
		desk_wall(&win->c, (Rect){ r.x, win->y + r.y, r.w, r.h }, r.x, r.y);
		pill(r_dock), pill(r_side);
		return;
	}
	draw_fill(&win->c, r, look.bar);
	if (!hem.px) return draw_fill(&win->c, (Rect){ r.x, 0, r.w, 1 }, look.bar_line);
	for (int x = r.x; x < r.x + r.w; x++) for (int y = 0; y < hem.h; y++) win->c.px[y * win->c.w + x] = hem.px[y * hem.w + x % hem.w];
}
/* The plate under a button: round in the island, as its icons and its ends. */
static void plate(Rect r, u32 colour) {
	Rect p = look.island ? (Rect){ r.x + S(2), r.y + S(4), r.w - S(4), r.h - S(8) } : (Rect){ r.x + S(2), r.y + S(6), r.w - S(4), r.h - S(9) };
	draw_round(&win->c, p, look.island ? p.h / 2 : S(look.radius), colour);
}
static void paint_task(int i) {
	const Task *t = &tasks[i];
	Rect r = r_task[i];
	int y = r.y + r.h / 2 + (look.island ? 0 : S(1)), name = is_named(t) && r.w > S(90), size = S(look.icon), low = look.island ? S(1) : 0;
	Icon ic = task_icon(t, size > r.w ? r.w : size);
	int x = name ? r.x + (look.island ? (r.h - ic.h) / 2 : S(10)) : r.x + (r.w - ic.w) / 2, tx = x + ic.w + S(8);
	if (t->active || i == hot) plate(r, t->active ? look.bar_press : look.bar_hover);
	draw_image(&win->c, ic.px, ic.w, ic.h, x, y - ic.h / 2);
	if (name) text_draw(&win->c, REGULAR, S(14), tx, y, r.x + r.w - S(12) - tx, look.bar_text, t->win[0]->title);
	if (!t->n) return;
	/* The line below: this one has the keyboard (long), or it only runs (short, one for each window up to three). */
	int m = t->active || name || t->n < 2 ? 1 : t->n > 3 ? 3 : t->n, w = name ? r.w - S(look.island ? 48 : 12) : S(t->active ? 18 : 6), all = m * w + (m - 1) * S(3);
	for (int k = 0; k < m; k++)
		draw_round(&win->c, (Rect){ r.x + (r.w - all) / 2 + k * (w + S(3)), r.y + r.h - S(3) - low, w, S(3) }, S(look.island ? 2 : 0) / 2, t->urgent ? look.danger : t->active ? look.bar_mark : look.bar_dim);
}
static void paint_one(int id) {
	Rect r = place(id);
	int y = r.y + r.h / 2 + (look.island ? 0 : S(1)), right = r.x + r.w - S(10), size = look.island ? S(look.icon) : S(24);
	if (!r.w) return;
	draw_clip(&r);
	ground(r);
	if (id >= 0) {
		paint_task(id);
	} else if (id == PEEK) {
		if (id == hot) draw_fill(&win->c, (Rect){ r.x, r.y + S(3), r.w, r.h - S(3) }, look.bar_press);
		draw_fill(&win->c, (Rect){ r.x, r.y + S(12), 1, r.h - S(20) }, look.bar_line);
	} else {
		if (id == hot || (id == START && menu_is_open())) plate(r, id == hot ? look.bar_hover : look.bar_press);
		if (id == START) {
			draw_icon(&win->c, look.island ? "start-round" : "start", size, look.word ? r.x + (look.island ? (r.h - size) / 2 : S(12)) : r.x + (r.w - size) / 2, y, 0);
			if (look.word) text_draw(&win->c, BOLD, S(14), right - text_width(BOLD, S(14), START_WORD), y, 0, look.bar_text, START_WORD);
		} else if (id == SOUND) {
			draw_icon(&win->c, sound_icon(), S(20), r.x + (r.w - S(20)) / 2, y, look.bar_text);
		} else {
			text_draw(&win->c, BOLD, S(13), right - text_width(BOLD, S(13), now), y - S(8), 0, look.bar_text, now);
			text_draw(&win->c, REGULAR, S(12), right - text_width(REGULAR, S(12), today), y + S(8), 0, look.bar_dim, today);
		}
	}
	draw_clip(NULL);
}
static void draw_one(int id) { paint_one(id), win_put(win, place(id)); }
void bar_draw(void) {
	Rect all = { 0, 0, win->w, win->h };
	if (!win->shown) return;
	floats = look.island && !tasks_covered();
	measure();
	ground(all);
	for (int i = PEEK; i < ntasks; i++) paint_one(i);
	win_put(win, all);
	tray_place(r_tray);
}
void bar_windows(void) { tasks_read(), bar_draw(); }

/* The seconds until the text of the clock changes. */
int bar_minute(void) {
	time_t t = time(NULL);
	char old[sizeof now], day[sizeof today];
	struct tm *m = localtime(&t);
	memcpy(old, now, sizeof old), memcpy(day, today, sizeof day);
	strftime(now, sizeof now, "%H:%M", m), strftime(today, sizeof today, "%a %d %b", m);
	/* A new day can have another width; a new minute has the same one. */
	if (win && strcmp(day, today)) bar_draw();
	else if (win && win->shown && strcmp(old, now)) draw_one(CLOCK);
	return 60 - m->tm_sec;
}
/* Keep a program in the bar, or take it off; the choice stays. */
static void pin(const char *id, int on) {
	char list[sizeof look.pinned] = "", old[sizeof look.pinned], *p = old, *one;
	size_t n = 0;
	snprintf(old, sizeof old, "%s", look.pinned);
	while ((one = strsep(&p, " "))) if (*one && strcmp(one, id)) n += snprintf(list + n, sizeof list - n, "%s%s", n ? " " : "", one);
	if (on && n + strlen(id) + 2 < sizeof list) snprintf(list + n, sizeof list - n, "%s%s", n ? " " : "", id);
	snprintf(look.pinned, sizeof look.pinned, "%s", list);
	own_load(), own_set("pinned", list);
	bar_windows();
}
static void on_task(int id) {
	if (asked < 0 || asked >= ntasks) return;
	Task *t = &tasks[asked];
	if (id >= 100 && id - 100 < t->n) window_show(t->win[id - 100]->id);
	else if (id == 1 && t->app >= 0) app_run(apps[t->app].exec);
	else if (id == 2 && t->app >= 0) pin(apps[t->app].id, !t->pinned);
	else if (id == 3) for (int i = 0; i < t->n; i++) window_close(t->win[i]->id);
}
/* The windows of a program, and with `more` what one can do with it. */
static void open_list(int i, int more) {
	Item items[PER_TASK + 4];
	int n = 0;
	Task *t = &tasks[asked = i];
	for (int k = 0; k < t->n; k++) items[n++] = (Item){ t->win[k]->title, t->app >= 0 ? apps[t->app].icon : "program", 100 + k };
	if (more) {
		if (n) items[n++] = (Item){ 0 };
		if (t->app >= 0) items[n++] = (Item){ t->n ? "New window" : "Open", "s-plus", 1 };
		if (t->app >= 0) items[n++] = (Item){ t->pinned ? "Take off the taskbar" : "Keep on the taskbar", "s-pin", 2 };
		if (t->n) items[n++] = (Item){ t->n > 1 ? "Close all windows" : "Close", "s-close", 3 };
	}
	list_open(items, n, win->x + r_task[i].x, win->y - S(8), 1, on_task);
}
void bar_peek(void) {
	unsigned long *on = x_prop(root, atoms[A_SHOW_DESKTOP], XA_CARDINAL, NULL);
	x_tell(root, atoms[A_SHOW_DESKTOP], !(on && *on), 0, 0);
	if (on) XFree(on);
}
static void click(int id, int button) {
	/* A popup is open: this click closes it, and a click on its own button does no more. */
	int menu = menu_is_open(), sound = sound_is_open();
	menu_close(), list_close(), sound_close();
	if (id == START && button == 1) return menu ? (void)0 : menu_toggle();
	if (id == PEEK) return bar_peek();
	if (id == SOUND && (button == 4 || button == 5)) return sound_wheel(button == 4);
	if (id == SOUND) return sound ? (void)0 : sound_toggle((Rect){ win->x + r_sound.x, win->y, r_sound.w, win->h });
	if (id < 0) return; /* also NONE: beside the buttons */
	Task *t = &tasks[id];
	if (button == 3) return open_list(id, 1);
	if ((!t->n || button == 2) && t->app >= 0) return app_run(apps[t->app].exec);
	if (t->n > 1) return open_list(id, 0);
	if (t->n) t->win[0]->id == focused && !t->win[0]->hidden ? window_minimise(focused) : window_show(t->win[0]->id);
}
void bar_pick(int n) { if (n < ntasks) click(n, 1); }
static void event(Win *w, XEvent *e) {
	int at = NONE, old = hot, x = e->xmotion.x, y = e->xmotion.y;
	if (e->type == Expose) return win_put(w, (Rect){ e->xexpose.x, e->xexpose.y, e->xexpose.width, e->xexpose.height });
	if (e->type != MotionNotify && e->type != ButtonPress && e->type != LeaveNotify) return;
	/* The lowest line of the screen belongs to the buttons: no aim needed. */
	for (int i = PEEK; i < ntasks && e->type != LeaveNotify; i++) if (i != NONE && in_rect(place(i), x, y < place(i).h ? y : place(i).h - 1)) at = i;
	if (at != hot) hot = at, draw_one(old), draw_one(hot);
	if (e->type == ButtonPress) click(at, e->xbutton.button);
}
/* Place and height, also for the window manager: nothing covers the bar. */
static void set_size(void) {
	int h = S(look.bar_h) + gap();
	long strut[12] = { 0, 0, 0, h, 0, 0, 0, 0, 0, 0, 0, sw - 1 };
	XSizeHints s = { .flags = USPosition | PPosition | PSize, .x = 0, .y = sh - h, .width = sw, .height = h };
	win_place(win, 0, sh - h, sw, h);
	XSetWMNormalHints(dpy, win->id, &s);
	XChangeProperty(dpy, win->id, atoms[A_STRUT], XA_CARDINAL, 32, PropModeReplace, (unsigned char *)strut, 12);
}
void bar_size(void) { set_size(), win_show(win), bar_draw(); }
/* A window manager that goes takes the bar off the screen, and the next one does
 * not know it. */
void bar_again(void) {
	XUnmapWindow(dpy, win->id), XSync(dpy, False);
	bar_size(), bar_windows();
}
void bar_open(void) {
	win = win_new(0, 0, 10, 10, 0, event);
	XChangeProperty(dpy, win->id, atoms[A_TYPE], XA_ATOM, 32, PropModeReplace, (unsigned char *)&atoms[A_DOCK], 1);
	win_name(win, "Taskbar");
	set_size();
	tasks_read();
	win_show(win);
	bar_minute();
	tray_open(win->id);
}
