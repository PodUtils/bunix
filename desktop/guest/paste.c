// SPDX-License-Identifier: 0BSD
/* After a paste, ask the active X client to process its events. A clipboard
 * reply can start a second request, so ask again after sending that reply. */
#include "agent.h"

#include <stdlib.h>
#include <time.h>

/* X and the window manager have the input already. A program that hangs must
 * not hold back the click on another window. A paste needs its text first, so
 * it waits longer. */
#define CLICK_MS 3000
#define PASTE_MS 30000

static struct x11 *x;
static uint32_t active, protocols, ping;
static uint32_t target, request, stamp;
/* The window whose program did not answer in its time. Nobody waits for it
 * again until it answers. */
static uint32_t late;
static int64_t until, limit;

static int64_t now(void)
{
	struct timespec t;
	clock_gettime(CLOCK_MONOTONIC, &t);
	return t.tv_sec * 1000LL + t.tv_nsec / 1000000;
}

static size_t property(uint32_t window, uint32_t atom, uint32_t type, uint8_t **reply)
{
	uint8_t r[24] = { 20 };
	p32(r + 4, window), p32(r + 8, atom), p32(r + 12, type), p32(r + 20, 256);
	x11_send(x, r, sizeof r);
	return x11_reply(x, reply);
}

static uint32_t focused(void)
{
	uint8_t *a;
	size_t n = property(x->root, active, 33 /* WINDOW */, &a);
	uint32_t w = n >= 36 && a[1] == 32 && g32(a + 16) == 1 ? g32(a + 32) : 0;
	free(a);
	return w;
}

static int answers_ping(uint32_t w)
{
	uint8_t *a;
	size_t n = property(w, protocols, 4 /* ATOM */, &a);
	int yes = 0;
	if (n && a[1] == 32)
		for (size_t at = 32; at + 4 <= n; at += 4) yes |= g32(a + at) == ping;
	free(a);
	return yes;
}

static void watch(uint32_t mask)
{
	uint8_t r[16] = { 2 };
	p32(r + 4, x->root), p32(r + 8, 0x800), p32(r + 12, mask);
	x11_send(x, r, sizeof r);
}

static void ask(void)
{
	uint8_t r[44] = { 25 };
	if (!++stamp) ++stamp;
	p32(r + 4, target);
	r[12] = 33 /* ClientMessage */, r[13] = 32;
	p32(r + 16, target), p32(r + 20, protocols);
	p32(r + 24, ping), p32(r + 28, stamp), p32(r + 32, target);
	x11_send(x, r, sizeof r);
	until = now() + limit;
}

void paste_start(struct x11 *server)
{
	x = server;
	active = x11_atom(x, "_NET_ACTIVE_WINDOW");
	protocols = x11_atom(x, "WM_PROTOCOLS");
	ping = x11_atom(x, "_NET_WM_PING");
}

void paste_reset(void)
{
	if (target && !late) watch(0);
	target = 0;
}

static void done(void)
{
	paste_reset();
	frame('y', request, NULL, 0);
}

/* ms until the program had its time, or -1. */
int paste_left(void)
{
	int64_t left = until - now();
	return !target ? -1 : left > 0 ? (int)left : 0;
}

void paste_late(int streaming)
{
	if (paste_left()) return;
	/* A long text is on its way, part by part. */
	if (streaming) {
		until = now() + 1000;
		return;
	}
	late = target;
	done();
}

void paste_wait(uint32_t id, int click)
{
	request = id;
	limit = click ? CLICK_MS : PASTE_MS;
	/* The client returns the ping to the root. Watch before reading focus,
	 * so a client that closes between the two operations cannot strand us. */
	watch(0x80000 | 0x400000 /* SubstructureNotify and PropertyChange */);
	target = focused();
	if (target == late && target && click) limit = 0;
	if (!target || !answers_ping(target)) {
		if (!late) watch(0);
		target = 0;
		frame('y', id, NULL, 0);
		return;
	}
	ask();
}

/* XIDs from one client's allocation have the same bits outside the mask.
 * Clipboard targets can use a hidden window from the active client. */
static int same_client(uint32_t window)
{
	return target && window && !((target ^ window) & ~x->id_mask);
}

void paste_replied(uint32_t window)
{
	if (same_client(window)) ask();
}

int paste_event(const uint8_t e[32], uint32_t streaming)
{
	int type = e[0] & 0x7f;
	if (late && type == 33 && e[1] == 32 && g32(e + 8) == protocols && g32(e + 12) == ping && g32(e + 20) == late) {
		late = 0;
		if (!target) return watch(0), 1;
	}
	if (!target) return 0;
	if (type == 33 && e[1] == 32 && g32(e + 4) == x->root && g32(e + 8) == protocols &&
	    g32(e + 12) == ping && g32(e + 16) == stamp && g32(e + 20) == target) {
		/* INCR ends with an empty property. That write starts the final ping. */
		if (!same_client(streaming)) done();
		return 1;
	}
	if (type == 28 && g32(e + 4) == x->root && g32(e + 8) == active && focused() != target) done();
	return 0;
}
