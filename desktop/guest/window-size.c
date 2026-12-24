/* SPDX-License-Identifier: 0BSD */
/* The size and the frame of a window: what its program takes, what the window
 * manager draws around it, and how both change when it gets a display of its
 * own and when it goes back to the desktop. */
#include "windows.h"
#include "displays.h"

#include <stdlib.h>
#include <string.h>

#define X windows_x

/* A message for the window manager. */
void tell(uint32_t id, uint32_t type, uint32_t a, uint32_t b, uint32_t c, uint32_t d, uint32_t e)
{
	uint8_t m[44] = { 25 };
	p32(m + 4, X.root), p32(m + 8, 3u << 19); /* SubstructureNotify, SubstructureRedirect */
	m[12] = 33, m[13] = 32;
	p32(m + 16, id), p32(m + 20, type), p32(m + 24, a), p32(m + 28, b), p32(m + 32, c), p32(m + 36, d), p32(m + 40, e);
	x11_send(&X, m, 44);
}

void move_to(uint32_t id, int x, int y, unsigned w, unsigned h)
{
	/* From the user's side (2), all four values, and they are for the window without its frame (static gravity). */
	tell(id, A.move, 2u << 12 | 15u << 8 | 10, x, y, w, h);
}

/* What the program says of its size (ICCCM, WM_NORMAL_HINTS). */
void sizes_of(struct win *w)
{
	enum { LEAST = 16, MOST = 32, STEP = 64, BASE = 256 };
	uint8_t *r;
	uint32_t v[18] = { 0 };
	size_t n = get(w->id, WM_NORMAL_HINTS, 0, 0, 18, &r);
	for (size_t i = 0; i < 18 && 4 * i + 4 <= n; i++) v[i] = g32(r + 32 + 4 * i);
	free(r);
	memset(&w->size, 0, sizeof w->size);
	for (int i = 5; i < 17; i++) if (v[i] > 32767) v[i] = 0;
	if (v[0] & LEAST) w->size.least_w = v[5], w->size.least_h = v[6];
	if (v[0] & MOST) w->size.most_w = v[7], w->size.most_h = v[8];
	if (v[0] & STEP) w->size.step_w = v[9], w->size.step_h = v[10];
	if (v[0] & BASE) w->size.base_w = v[15], w->size.base_h = v[16];
	else w->size.base_w = w->size.least_w, w->size.base_h = w->size.least_h;
}

static unsigned suit1(unsigned v, unsigned least, unsigned most, unsigned step, unsigned base)
{
	/* A terminal counts in letters. */
	if (step > 1 && v > base) v = base + (v - base) / step * step;
	if (most && v > most) v = most;
	return v < least ? least : v;
}

/* The size that the program takes in place of this one. */
void suit(const struct win *w, unsigned *width, unsigned *height)
{
	*width = suit1(*width, w->size.least_w, w->size.most_w, w->size.step_w, w->size.base_w);
	*height = suit1(*height, w->size.least_h, w->size.most_h, w->size.step_h, w->size.base_h);
}

/* What the window manager draws around it: left, right, top, bottom. */
void frame_of(const struct win *w, unsigned side[4])
{
	uint8_t *r;
	size_t n = get(w->id, A.frame, CARDINAL, 0, 4, &r);
	for (int i = 0; i < 4; i++) {
		side[i] = n == 16 ? g32(r + 32 + 4 * i) : 0;
		if (side[i] > 200) side[i] = 0;
	}
	free(r);
}

/* No frame of the window manager: the browser window has one. What was there before is kept at the window. */
void bare(struct win *w, int on)
{
	uint8_t *r, set[24] = { 18, 0 }, kept[40] = { 0 };
	size_t n;
	if (on) {
		if (get(w->id, A.home, CARDINAL, 0, 10, &r) == 40) w->edge = g32(r + 48) & 2 && !g32(r + 56);
		if (r) { free(r); return; }
		p32(kept, (uint32_t)w->x), p32(kept + 4, (uint32_t)w->y), p32(kept + 8, w->w), p32(kept + 12, w->h);
		n = get(w->id, A.hints, 0, 0, 5, &r);
		if (n == 20) memcpy(kept + 16, r + 32, 20);
		free(r);
		w->edge = g32(kept + 16) & 2 && !g32(kept + 24);
		p32(set + 4, w->id), p32(set + 8, A.home), p32(set + 12, CARDINAL), set[16] = 32, p32(set + 20, 10);
		p32(kept + 36, w->large);
		x11_send2(&X, set, 24, kept, 40);
		uint8_t hints[20];
		memcpy(hints, kept + 16, 20);
		p32(hints, g32(hints) | 2), p32(hints + 8, 0);
		p32(set + 8, A.hints), p32(set + 12, A.hints), p32(set + 20, 5);
		x11_send2(&X, set, 24, hints, 20);
		if (w->large) tell(w->id, A.state, 0, A.wide, A.tall, 2, 0);
		return;
	}
	if (get(w->id, A.home, CARDINAL, 0, 10, &r) != 40) { free(r); return; }
	memcpy(kept, r + 32, 40);
	free(r);
	uint8_t del[12] = { 19 };
	p32(del + 4, w->id);
	if (g32(kept + 16) | g32(kept + 20) | g32(kept + 24)) {
		p32(set + 4, w->id), p32(set + 8, A.hints), p32(set + 12, A.hints), set[16] = 32, p32(set + 20, 5);
		x11_send2(&X, set, 24, kept + 16, 20);
	} else {
		p32(del + 8, A.hints);
		x11_send(&X, del, 12);
	}
	p32(del + 8, A.home);
	x11_send(&X, del, 12);
	/* Where it was, but on the desktop of now. */
	const struct display *d = display_at(0);
	int32_t x = g32(kept), y = g32(kept + 4);
	uint32_t ww = g32(kept + 8), hh = g32(kept + 12);
	if (x + 40 > d->w || x < 0) x = 40;
	if (y + 40 > d->h || y < 24) y = 40;
	if (w->edge) tell(w->id, A.state, 0, A.wide, A.tall, 2, 0);
	w->edge = 0;
	move_to(w->id, x, y, ww < d->w ? ww : d->w, hh < d->h ? hh : d->h);
	if (g32(kept + 36)) tell(w->id, A.state, 1, A.wide, A.tall, 2, 0);
}
