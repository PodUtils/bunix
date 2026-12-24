/* SPDX-License-Identifier: 0BSD */
/* The windows of the programs, for a page that gives some of them a browser
 * window of their own. Each of those programs gets a display (displays.c) that
 * it fills. Its dialogs go with it.
 *
 * Orders of the page ("W", words):
 *   watch                 tell all windows now, and each change from now on
 *   put N ID WIDTH HEIGHT the program window ID fills the display N
 *   size N WIDTH HEIGHT   the browser window has another size
 *   take N                the program goes back to the desktop, and N is off
 *   front N               the user has this display before them: its program gets the keys
 *   look N                the same, but a click follows, which does that by itself
 *   close ID              ask the program to close this window, as its button does
 * and those of apps.c. To the page ("w"), a first line and then more lines or bytes:
 *   window ID PARENT DISPLAY WIDTH HEIGHT FLAGS PID UNIT MARK / CLASS / TITLE
 *                         FLAGS: d a dialog, f full screen, - none. UNIT: of systemd, or -.
 *                         MARK: of this window only; X gives an ID again
 *   icon ID WIDTH HEIGHT  and the pixels, B G R A
 *   gone ID
 *   displays N            there can be so many, with that of the desktop
 *   all                   after the answer to "watch"
 *   display N WIDTH HEIGHT ID   what it shows now; WIDTH 0: it is off
 *   placed N              the program fills it from now on
 *   full N ID             there is no room for this display
 *   wish ID               the user chose it in the menu of the desktop
 *
 * It has a connection to X of its own: agent.c reads the clipboard's events. */
#include "agent.h"
#include "displays.h"
#include "windows.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/random.h>
#include <time.h>

#define MAX_WINDOWS 128
/* A program that moves its window itself is put back, so many times after an order. */
#define TRIES 6

struct atoms A;
struct x11 windows_x = { .fd = -1 };
#define X windows_x
static struct win wins[MAX_WINDOWS];
static int count, displays, watched, front, guards;
static time_t guard_time;
/* The program of each display, its last active window, the size that the page asked for, and that which the program takes. */
static struct { uint32_t id, last; uint16_t w, h, fit_w, fit_h; int tries, placed; } P[MAX_DISPLAYS];

/* X has taken all of ours: what another connection asks now comes after it. */
static void settle(void)
{
	uint8_t q[4] = { 43 }, *r;
	x11_send(&X, q, 4);
	if (x11_reply(&X, &r)) free(r);
}

static struct win *find(uint32_t id)
{
	for (int i = 0; id && i < count; i++) if (wins[i].id == id) return &wins[i];
	return NULL;
}

static int put_on(uint32_t id)
{
	for (int n = 1; n < displays; n++) if (P[n].id == id) return n;
	return 0;
}

int home(struct win *w)
{
	for (int i = 0; w && i < 8; i++) {
		int n = put_on(w->id);
		if (n || !w->parent) return n;
		w = find(w->parent);
	}
	return 0;
}

static void say_display(int n)
{
	char s[64];
	const struct display *d = display_at(n);
	int k = snprintf(s, sizeof s, "display %d %u %u %u", n, d ? d->w : 0, d ? d->h : 0, P[n].id);
	frame('w', 0, s, k);
}

/* Where the window is now, without what the window manager draws around it. */
static void place_of(struct win *w)
{
	uint8_t g[8] = { 14 }, t[16] = { 40 }, *r;
	p32(g + 4, w->id);
	x11_send(&X, g, 8);
	if (!x11_reply(&X, &r)) return;
	w->w = g16(r + 16), w->h = g16(r + 18);
	free(r);
	p32(t + 4, w->id), p32(t + 8, X.root);
	x11_send(&X, t, 16);
	if (!x11_reply(&X, &r)) return;
	w->x = g16(r + 12), w->y = g16(r + 14);
	free(r);
}

static void state_of(struct win *w)
{
	uint8_t *r;
	size_t n = get(w->id, A.state, ATOM, 0, 32, &r);
	w->full = w->large = 0;
	int hidden = 0;
	for (size_t i = 0; i + 4 <= n; i += 4) {
		uint32_t a = g32(r + 32 + i);
		if (a == A.full) w->full = 1;
		if (a == A.hidden) hidden = 1;
		if (a == A.wide || a == A.tall) w->large = 1;
	}
	free(r);
	/* A browser window cannot be made small by its program: so the program stays open. */
	if (hidden && put_on(w->id)) tell(w->id, A.active, 2, 0, 0, 0, 0);
}

/* The program window fills its display. */
static void fit(int n)
{
	const struct display *d = display_at(n);
	struct win *w = find(P[n].id);
	if (!w || !d || !d->w) return;
	int there = w->x == d->x && w->y == d->y, fills = there && w->w == P[n].fit_w && w->h == P[n].fit_h;
	if (!P[n].placed && (fills || w->full || (there && P[n].tries < TRIES) || P[n].tries <= 0)) {
		char s[24];
		P[n].placed = 1;
		if (watched) frame('w', 0, s, snprintf(s, sizeof s, "placed %d", n));
	}
	if (fills || w->full || P[n].tries-- <= 0) return;
	if (w->edge) tell(w->id, A.state, 0, A.wide, A.tall, 2, 0);
	move_to(w->id, d->x, d->y, P[n].fit_w, P[n].fit_h);
	if (w->edge) tell(w->id, A.state, 1, A.wide, A.tall, 2, 0);
}

static void set_display(int n, unsigned w, unsigned h)
{
	int moved = display_set(n, w, h);
	if (moved < 0) {
		char s[40];
		frame('w', 0, s, snprintf(s, sizeof s, "full %d %u", n, P[n].id));
		return;
	}
	for (int i = 1; i < displays; i++) {
		if (!(moved >> i & 1)) continue;
		P[i].tries = TRIES;
		say_display(i);
		fit(i);
		/* The dialogs of the program go with it: about the middle of the display. */
		const struct display *d = display_at(i);
		for (int k = 0; d->w && k < count; k++)
			if (wins[k].id != P[i].id && home(&wins[k]) == i && display_with(wins[k].x, wins[k].y) != i)
				move_to(wins[k].id, d->x + (d->w > wins[k].w ? (d->w - wins[k].w) / 2 : 0), d->y + (d->h > wins[k].h ? (d->h - wins[k].h) / 2 : 0), wins[k].w, wins[k].h);
	}
}

/* The display has the size that the page asked for, as near as the program takes it. A dialog that is larger than that makes the display larger, and the page draws all smaller. */
static void fill(int n)
{
	struct win *w = find(P[n].id);
	unsigned width = P[n].w, height = P[n].h, side[4];
	if (!w) return;
	suit(w, &width, &height);
	P[n].fit_w = width, P[n].fit_h = height, P[n].tries = TRIES;
	for (int i = 0; i < count; i++) {
		if (!wins[i].dialog || wins[i].skip || wins[i].id == P[n].id || home(&wins[i]) != n) continue;
		frame_of(&wins[i], side);
		unsigned dw = wins[i].w + side[0] + side[1], dh = wins[i].h + side[2] + side[3];
		if (dw > width) width = dw;
		if (dh > height) height = dh;
	}
	set_display(n, width, height);
	fit(n);
}

/* A dialog came, went, or has another size: it must be inside of the display of its program. */
static void dialog_at(int n, struct win *w)
{
	const struct display *d = display_at(n);
	unsigned side[4];
	if (!n || !d->w) return;
	fill(n);
	if (!w) return;
	frame_of(w, side);
	int x = w->x, y = w->y, right = d->x + d->w - w->w - side[1], bottom = d->y + d->h - w->h - side[3], left = d->x + side[0], top = d->y + side[2];
	if (x > right) x = right;
	if (y > bottom) y = bottom;
	if (x < left) x = left;
	if (y < top) y = top;
	if (x != w->x || y != w->y) move_to(w->id, x, y, w->w, w->h);
}

static void leave(int n)
{
	struct win *w = find(P[n].id);
	P[n].id = P[n].last = 0;
	if (w) bare(w, 0), say_window(w);
	set_display(n, 0, 0);
	if (front == n) front = 0;
}

/* The keys go to the program that the user has before them. */
static void activate(void)
{
	struct win *w = find(get32(X.root, A.active, WINDOW));
	/* It has them already. To ask again would close its open menu. */
	if (w && home(w) == front) return;
	w = find(P[front].last);
	if (!w || home(w) != front) w = find(P[front].id);
	if (w) tell(w->id, A.active, 2, 0, 0, 0, 0);
	else {
		/* A desktop without a window: nobody gets them, and not the program of another browser window. */
		uint8_t f[12] = { 42 };
		x11_send(&X, f, 12);
	}
	settle();
}

/* A program can take the keys, for example with a new window. It gets them only on the display that the user looks at. */
static void active_changed(void)
{
	uint32_t id = get32(X.root, A.active, WINDOW);
	struct win *w = find(id);
	int any = 0;
	if (!w) return;
	for (int n = 1; n < displays; n++) any |= P[n].id != 0;
	int n = home(w);
	P[n].last = id;
	if (!any || n == front) return;
	time_t t = time(NULL);
	if (t != guard_time) guard_time = t, guards = 0;
	if (guards++ < 4) activate();
}

static void look_at(struct win *w, uint32_t id)
{
	uint8_t s[16] = { 2 }, *r;
	memset(w, 0, sizeof *w);
	w->id = id;
	p32(s + 4, id), p32(s + 8, 1u << 11), p32(s + 12, 1u << 17 | 1u << 22); /* StructureNotify, PropertyChange */
	x11_send(&X, s, 16);
	w->parent = get32(id, WM_TRANSIENT_FOR, WINDOW);
	if (w->parent == X.root) w->parent = 0;
	w->dialog = w->parent != 0;
	w->pid = get32(id, A.pid, CARDINAL);
	size_t n = get(id, A.type, ATOM, 0, 8, &r);
	for (size_t i = 0; i + 4 <= n; i += 4) if (g32(r + 32 + i) == A.dock || g32(r + 32 + i) == A.desktop || g32(r + 32 + i) == A.splash) w->skip = 1;
	free(r);
	/* It stays at the window, so another agent finds it too. */
	if (get(id, A.mark, STRING, 0, 2, &r) == 8) memcpy(w->mark, r + 32, 8);
	else if (getrandom(w->mark, 8, 0) == 8) {
		uint8_t set[24] = { 18, 0 };
		p32(set + 4, id), p32(set + 8, A.mark), p32(set + 12, STRING), set[16] = 8, p32(set + 20, 8);
		x11_send2(&X, set, 24, w->mark, 8);
	}
	free(r);
	place_of(w);
	state_of(w);
	sizes_of(w);
}

/* The window manager has another list of windows. */
static void list_changed(void)
{
	uint8_t *r;
	size_t n = get(X.root, A.list, WINDOW, 0, MAX_WINDOWS, &r);
	for (int i = 0; i < count; i++) wins[i].seen = 0;
	for (size_t i = 0; i + 4 <= n; i += 4) {
		uint32_t id = g32(r + 32 + i);
		struct win *w = find(id);
		if (!w && count < MAX_WINDOWS) {
			look_at(w = &wins[count++], id);
			if (watched && !w->skip) say_window(w), say_icon(w);
			/* A new window of a program is its own thing, and does not cover the display of the first one. */
			const struct display *d = display_at(0);
			if (w->dialog && home(w)) dialog_at(home(w), w);
			else if (!home(w) && d && display_with(w->x, w->y)) move_to(id, 60, 60, w->w < d->w ? w->w : d->w, w->h < d->h ? w->h : d->h);
		}
		if (w) w->seen = 1;
	}
	free(r);
	for (int i = 0; i < count; i++) {
		if (wins[i].seen) continue;
		char s[32];
		uint32_t id = wins[i].id;
		int dialog = wins[i].dialog ? home(&wins[i]) : 0;
		wins[i--] = wins[--count];
		if (watched) frame('w', 0, s, snprintf(s, sizeof s, "gone %u", id));
		int on = put_on(id);
		if (on) leave(on);
		else if (dialog) dialog_at(dialog, NULL);
	}
}

static void event(const uint8_t *e)
{
	struct win *w;
	switch (e[0] & 0x7f) {
	case 28: { /* PropertyNotify */
		uint32_t id = g32(e + 4), atom = g32(e + 8);
		if (id == X.root) {
			if (atom == A.list) list_changed();
			else if (atom == A.active) active_changed();
			return;
		}
		if (!(w = find(id)) || w->skip) return;
		if (atom == A.state) state_of(w), fit(put_on(id));
		else if (atom == WM_TRANSIENT_FOR) w->parent = get32(id, atom, WINDOW), w->dialog = w->parent != 0;
		else if (atom == WM_NORMAL_HINTS) {
			struct sizes was = w->size;
			sizes_of(w);
			if (memcmp(&was, &w->size, sizeof was) && put_on(id)) fill(put_on(id));
			return;
		} else if (atom == A.icon && watched) return say_icon(w);
		else if (atom != A.name && atom != WM_NAME && atom != WM_CLASS) return;
		if (watched) say_window(w);
		return;
	}
	case 22: { /* ConfigureNotify, from X or from the window manager */
		uint32_t id = g32(e + 8);
		if (g32(e + 4) != id) return;
		if (id == X.root) {
			for (int n = 1; n < displays; n++) if (P[n].id) { set_display(0, 0, 0); break; }
			return;
		}
		if (!(w = find(id)) || w->skip) return;
		unsigned ow = w->w, oh = w->h;
		place_of(w);
		int n = put_on(id);
		if (n) fit(n);
		else if (w->dialog && (ow != w->w || oh != w->h)) dialog_at(home(w), w);
		if (watched && (ow != w->w || oh != w->h)) say_window(w);
		return;
	}
	}
}

/* A program of the desktop asks: the page shall give this window, or the active one, a browser window. */
int windows_wish(uint32_t id)
{
	char s[32];
	struct win *w = find(id ? id : get32(X.root, A.active, WINDOW));
	while (w && w->parent && find(w->parent)) w = find(w->parent);
	if (!w || w->skip || !watched) return 0;
	frame('w', 0, s, snprintf(s, sizeof s, "wish %u", w->id));
	return 1;
}

int windows_fd(void) { return X.fd; }

void windows_read(void)
{
	if (x11_read(&X)) exit(0); /* The session ended. */
	windows_events();
}

void windows_events(void)
{
	uint8_t e[32];
	while (X.fd >= 0 && x11_event(&X, e)) event(e);
}

int windows_start(void)
{
	if (x11_open(&X)) return X.fd = -1, 0;
	displays = displays_start(&X);
	if (displays < 2) return 0;
	const struct { uint32_t *to; const char *name; } names[] = {
		{ &A.list, "_NET_CLIENT_LIST" }, { &A.active, "_NET_ACTIVE_WINDOW" }, { &A.name, "_NET_WM_NAME" }, { &A.utf8, "UTF8_STRING" }, { &A.pid, "_NET_WM_PID" },
		{ &A.icon, "_NET_WM_ICON" }, { &A.type, "_NET_WM_WINDOW_TYPE" }, { &A.dock, "_NET_WM_WINDOW_TYPE_DOCK" }, { &A.desktop, "_NET_WM_WINDOW_TYPE_DESKTOP" },
		{ &A.splash, "_NET_WM_WINDOW_TYPE_SPLASH" },
		{ &A.state, "_NET_WM_STATE" }, { &A.full, "_NET_WM_STATE_FULLSCREEN" }, { &A.hidden, "_NET_WM_STATE_HIDDEN" },
		{ &A.wide, "_NET_WM_STATE_MAXIMIZED_HORZ" }, { &A.tall, "_NET_WM_STATE_MAXIMIZED_VERT" }, { &A.hints, "_MOTIF_WM_HINTS" },
		{ &A.close, "_NET_CLOSE_WINDOW" }, { &A.move, "_NET_MOVERESIZE_WINDOW" }, { &A.home, "_BUNIX_HOME" }, { &A.mark, "_BUNIX_MARK" }, { &A.frame, "_NET_FRAME_EXTENTS" },
	};
	for (size_t i = 0; i < sizeof names / sizeof *names; i++) *names[i].to = x11_atom(&X, names[i].name);
	return 1;
}

/* The page wants to know the windows: until then nobody asks X for them. */
static void watch(void)
{
	uint8_t s[16] = { 2 };
	if (!watched) {
		p32(s + 4, X.root), p32(s + 8, 1u << 11), p32(s + 12, 1u << 17 | 1u << 22);
		x11_send(&X, s, 16);
	}
	watched = 1;
	char many[24];
	frame('w', 0, many, snprintf(many, sizeof many, "displays %d", displays));
	list_changed();
	for (int i = 0; i < count; i++) {
		if (wins[i].skip) continue;
		wins[i].said = 0;
		say_window(&wins[i]);
		say_icon(&wins[i]);
	}
	for (int n = 1; n < displays; n++) if (P[n].id) say_display(n);
	frame('w', 0, "all", 3);
}

void windows_order(const uint8_t *d, size_t n)
{
	char s[256], verb[16];
	unsigned a = 0, b = 0, c = 0, e = 0;
	if (displays < 2 || n >= sizeof s) return;
	memcpy(s, d, n);
	s[n] = 0;
	if (apps_order(s)) return;
	int k = sscanf(s, "%15s %u %u %u %u", verb, &a, &b, &c, &e) - 1;
	if (k < 0) return;
	if (!strcmp(verb, "watch")) watch();
	else if (!strcmp(verb, "close") && k == 1 && find(a)) tell(a, A.close, 0, 2, 0, 0, 0);
	else if (a >= (unsigned)displays) return;
	else if (!strcmp(verb, "front") && k == 1) front = a, activate();
	else if (!strcmp(verb, "look") && k == 1) front = a;
	else if (!a) return;
	else if (!strcmp(verb, "put") && k == 4) {
		struct win *w = find(b);
		int old = put_on(b);
		if (!w || !c || !e) return;
		if (old && old != (int)a) P[old].id = P[old].last = 0, set_display(old, 0, 0);
		if (P[a].id && P[a].id != b) leave(a);
		P[a].id = b, P[a].w = c, P[a].h = e, P[a].placed = 0;
		bare(w, 1);
		settle();
		fill(a);
		/* A dialog that goes into a window of its own leaves the display of its program. */
		if (w->dialog && find(w->parent)) dialog_at(home(find(w->parent)), NULL);
		say_window(w);
		state_of(w);
	} else if (!strcmp(verb, "size") && k == 3 && P[a].id && b && c) {
		P[a].w = b, P[a].h = c;
		fill(a);
	} else if (!strcmp(verb, "take") && P[a].id) leave(a);
	settle();
}
