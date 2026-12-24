/* SPDX-License-Identifier: 0BSD */
/* The displays after the first one: each shows one program, and the page puts
 * it into a browser window of its own. They are outputs of X (RandR) beside
 * each other on its one screen, so X draws there as on the desktop, and nothing
 * covers anything. The first display is that of the desktop; the helper of the
 * agent sets its size, and this file only keeps away from it. */
#include "displays.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* What a window manager draws around a window must not reach the next display. */
#define GAP 64
/* The most that the driver takes on each side. */
#define MOST 8192

static struct x11 *X;
static uint8_t randr;
static struct {
	struct display on;
	uint32_t output, crtc, mode;
	/* The room that it has: a window that the user makes a little larger stays where it is. */
	uint16_t room_w, room_h;
} D[MAX_DISPLAYS];
static int count;
/* The size of the whole screen, and of its last change by us. */
static unsigned screen_w, screen_h;

static unsigned up(unsigned v, unsigned to) { return (v + to - 1) / to * to; }

static uint8_t *ask(void *req, size_t n)
{
	uint8_t *r;
	x11_send(X, req, n);
	return x11_reply(X, &r) ? r : NULL;
}

/* What X has now: the first display, which others set, and the screen. */
static void look(void)
{
	uint8_t g[8] = { 14 }, c[12] = { randr, 20 }, *r;
	p32(g + 4, X->root);
	if ((r = ask(g, 8))) screen_w = g16(r + 16), screen_h = g16(r + 18);
	free(r);
	p32(c + 4, D[0].crtc);
	if ((r = ask(c, 12))) D[0].on = (struct display){ g16(r + 12), g16(r + 14), g16(r + 16), g16(r + 18) };
	free(r);
	D[0].room_w = D[0].on.w, D[0].room_h = D[0].on.h;
}

/* Find the outputs "Virtual-1", "Virtual-2"... with a CRTC for each. */
int displays_start(struct x11 *x)
{
	uint8_t req[8] = { 0, 25 }, *r;
	X = x;
	count = 0;
	x11_extension(x, "RANDR", &randr);
	if (!randr) return 0;
	uint8_t version[12] = { randr, 0 };
	p32(version + 4, 1), p32(version + 8, 5);
	free(ask(version, 12));
	req[0] = randr;
	p32(req + 4, x->root);
	if (!(r = ask(req, 8))) return 0;
	unsigned crtcs = g16(r + 16), outputs = g16(r + 18), used = 0;
	for (unsigned i = 0; i < outputs && count < MAX_DISPLAYS; i++) {
		uint8_t o[12] = { randr, 9 }, *a;
		p32(o + 4, g32(r + 32 + 4 * crtcs + 4 * i));
		if (!(a = ask(o, 12))) break;
		/* The CRTCs that it can have. Each display has one for itself. */
		unsigned can = g16(a + 26);
		uint32_t mine = 0;
		for (unsigned k = 0; k < can && !mine; k++)
			for (unsigned j = 0; j < crtcs; j++)
				if (g32(a + 36 + 4 * k) == g32(r + 32 + 4 * j) && !(used >> j & 1)) {
					mine = g32(r + 32 + 4 * j);
					used |= 1u << j;
					break;
				}
		free(a);
		if (!mine) break;
		D[count].output = g32(o + 4);
		D[count++].crtc = mine;
	}
	free(r);
	if (count) look();
	return count;
}

static int apart(int n, int x, int y)
{
	if (x + D[n].room_w > MOST || y + D[n].room_h > MOST) return 0;
	for (int i = 0; i < count; i++) {
		if (i == n || !D[i].on.w) continue;
		if (x < D[i].on.x + D[i].room_w + GAP && D[i].on.x < x + D[n].room_w + GAP && y < D[i].on.y + D[i].room_h + GAP && D[i].on.y < y + D[n].room_h + GAP) return 0;
	}
	return 1;
}

static void box(unsigned *w, unsigned *h)
{
	*w = *h = 0;
	for (int i = 0; i < count; i++) {
		if (!D[i].on.w) continue;
		/* As xrandr counts it, which sets the first display: else the two would change it in turns. */
		unsigned r = D[i].on.x + D[i].on.w, b = D[i].on.y + D[i].on.h;
		if (r > *w) *w = r;
		if (b > *h) *h = b;
	}
}

/* The place beside the others with which the screen stays smallest. */
static int settle(int n)
{
	unsigned best = ~0u, w, h;
	struct display *d = &D[n].on;
	int bx = -1, by = -1;
	d->w = d->w ? d->w : 1;
	for (int i = -1; i < count; i++) for (int k = -1; k < count; k++) {
		if ((i >= 0 && (i == n || !D[i].on.w)) || (k >= 0 && (k == n || !D[k].on.w))) continue;
		int x = i < 0 ? 0 : (int)up(D[i].on.x + D[i].room_w + GAP, 8), y = k < 0 ? 0 : D[k].on.y + D[k].room_h + GAP;
		if (!apart(n, x, y)) continue;
		d->x = x, d->y = y;
		box(&w, &h);
		if (w * h < best) best = w * h, bx = x, by = y;
	}
	if (bx < 0) return 0;
	d->x = bx, d->y = by;
	return 1;
}

static void drop_mode(int n)
{
	uint8_t off[12] = { randr, 19 }, end[8] = { randr, 17 };
	if (!D[n].mode) return;
	p32(off + 4, D[n].output), p32(off + 8, D[n].mode);
	x11_send(X, off, 12);
	p32(end + 4, D[n].mode);
	x11_send(X, end, 8);
	D[n].mode = 0;
}

/* A mode of exactly this size, for this display only. */
static int make_mode(int n)
{
	static unsigned number;
	unsigned w = D[n].on.w, h = D[n].on.h;
	char name[40];
	uint8_t m[40] = { randr, 16 }, *r, add[12] = { randr, 18 };
	snprintf(name, sizeof name, "window-%d-%u", n, ++number);
	p32(m + 4, X->root);
	uint8_t *i = m + 8;
	p16(i + 4, w), p16(i + 6, h);
	p32(i + 8, (w + 160) * (h + 40) * 60u);
	p16(i + 12, w + 48), p16(i + 14, w + 80), p16(i + 16, w + 160);
	p16(i + 20, h + 3), p16(i + 22, h + 9), p16(i + 24, h + 40), p16(i + 26, strlen(name));
	x11_send2(X, m, 40, name, strlen(name));
	if (!x11_reply(X, &r)) return 0;
	D[n].mode = g32(r + 8);
	free(r);
	p32(add + 4, D[n].output), p32(add + 8, D[n].mode);
	x11_send(X, add, 12);
	return 1;
}

/* Show this display, or with `on` = 0 nothing on it. */
static int show(int n, int on)
{
	uint8_t c[32] = { randr, 21 }, *r;
	p32(c + 4, D[n].crtc);
	if (on) p16(c + 16, D[n].on.x), p16(c + 18, D[n].on.y), p32(c + 20, D[n].mode), p32(c + 28, D[n].output);
	p16(c + 24, 1);
	if (!(r = ask(c, on ? 32 : 28))) return 0;
	int ok = r[1] == 0;
	free(r);
	return ok;
}

static void resize_screen(unsigned w, unsigned h)
{
	uint8_t s[20] = { randr, 7 };
	p32(s + 4, X->root), p16(s + 8, w), p16(s + 10, h);
	p32(s + 12, w * 254 / 960), p32(s + 16, h * 254 / 960);
	x11_send(X, s, 20);
	screen_w = w, screen_h = h;
}

const struct display *display_at(int n) { return n >= 0 && n < count ? &D[n].on : NULL; }

int display_set(int n, unsigned w, unsigned h)
{
	struct display was[MAX_DISPLAYS];
	unsigned bw, bh, moved = 0;
	if (n < 0 || n >= count || w > 4096 || h > 4096) return -1;
	look();
	for (int i = 0; i < count; i++) was[i] = D[i].on;
	if (n && (D[n].on.w != w || D[n].on.h != h)) {
		int stays = D[n].on.w && w && w <= D[n].room_w && h <= D[n].room_h;
		D[n].on.w = w, D[n].on.h = h;
		if (!w) D[n].room_w = D[n].room_h = 0;
		else if (!stays) {
			D[n].room_w = up(w, 128), D[n].room_h = up(h, 128);
			if (!settle(n)) {
				D[n].on = was[n];
				return -1;
			}
		}
	}
	/* The desktop can have grown into another one. */
	for (int i = 1; i < count; i++) if (D[i].on.w && !apart(i, D[i].on.x, D[i].on.y)) settle(i);
	box(&bw, &bh);
	if (screen_w * screen_h > 2 * bw * bh) {
		/* Much of it is empty: put all together again. */
		for (int i = 1; i < count; i++) if (D[i].on.w) settle(i);
		box(&bw, &bh);
	}
	/* Programs draw all of their windows again when the screen has another size: so it changes only when it must. */
	int larger = bw > screen_w || bh > screen_h, smaller = screen_w * screen_h > 2 * bw * bh;
	uint8_t hold[4] = { 36 };
	x11_send(X, hold, 4);
	for (int i = 1; i < count; i++) {
		int other = memcmp(&was[i], &D[i].on, sizeof was[i]) != 0;
		if (!other) continue;
		moved |= 1u << i;
		if (was[i].w) show(i, 0);
	}
	if (larger || smaller) {
		unsigned nw = larger && bw < screen_w ? screen_w : bw, nh = larger && bh < screen_h ? screen_h : bh;
		resize_screen(nw < 320 ? 320 : nw, nh < 200 ? 200 : nh);
	}
	for (int i = 1; i < count; i++) {
		if (!(moved >> i & 1)) continue;
		if (was[i].w != D[i].on.w || was[i].h != D[i].on.h) {
			drop_mode(i);
			if (D[i].on.w && !make_mode(i)) D[i].on.w = 0;
		}
		if (D[i].on.w && !show(i, 1)) {
			fprintf(stderr, "web-desktop-agent: X does not show display %d with %ux%u\n", i, D[i].on.w, D[i].on.h);
			D[i].on.w = 0;
		}
	}
	hold[0] = 37;
	x11_send(X, hold, 4);
	return moved;
}

int display_first(uint32_t output) { return !count || output == D[0].output; }

int display_with(int x, int y)
{
	for (int i = 0; i < count; i++) {
		const struct display *d = &D[i].on;
		if (d->w && x >= d->x - GAP / 2 && y >= d->y - GAP / 2 && x < d->x + d->w + GAP / 2 && y < d->y + d->h + GAP / 2) return i;
	}
	return 0;
}
