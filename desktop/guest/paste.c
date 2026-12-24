// SPDX-License-Identifier: 0BSD
/* After a click or a paste, ask the X client that got it to process its
 * events. A clipboard reply can start a second request, so ask again after
 * sending that reply. There is no limit of time: a letter that goes out too
 * early lands in the wrong place. When the user turns to another window,
 * nobody waits for a program that hangs (paste_escape). */
#include "agent.h"

#include <stdlib.h>

static struct x11 *x;
static uint32_t active, protocols, ping, state;
static uint32_t target, request, stamp;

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

/* A window that the window manager manages, and that is still there. */
static int managed(uint32_t w)
{
	uint8_t *a;
	size_t n = property(w, state, 0, &a);
	int yes = n && g32(a + 8);
	free(a);
	return yes;
}

/* XIDs from one client's allocation have the same bits outside the mask. */
static int same(uint32_t a, uint32_t b)
{
	return a && b && !((a ^ b) & ~x->id_mask);
}

/* The window that got the click: the managed one under the pointer. A menu is
 * not managed; it belongs to the active window if the same program has both.
 * The panel and the desktop itself have nobody to wait for. */
static uint32_t clicked(void)
{
	uint32_t w = x->root, focus;
	for (int i = 0; i < 8; i++) {
		uint8_t r[8] = { 38 /* QueryPointer */ }, *a;
		p32(r + 4, w);
		x11_send(x, r, sizeof r);
		uint32_t child = x11_reply(x, &a) ? g32(a + 12) : 0;
		free(a);
		if (!child) break;
		w = child;
		if (managed(w)) return w;
	}
	focus = focused();
	return w != x->root && same(w, focus) ? focus : 0;
}

/* The child of the root that has this window. */
static uint32_t frame_of(uint32_t w)
{
	for (int i = 0; i < 8 && w; i++) {
		uint8_t r[8] = { 15 /* QueryTree */ }, *a;
		p32(r + 4, w);
		x11_send(x, r, sizeof r);
		uint32_t parent = x11_reply(x, &a) ? g32(a + 12) : 0;
		free(a);
		if (parent == x->root) return w;
		w = parent;
	}
	return 0;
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
}

void paste_start(struct x11 *server)
{
	x = server;
	active = x11_atom(x, "_NET_ACTIVE_WINDOW");
	protocols = x11_atom(x, "WM_PROTOCOLS");
	ping = x11_atom(x, "_NET_WM_PING");
	state = x11_atom(x, "WM_STATE");
}

void paste_reset(void)
{
	if (target) watch(0);
	target = 0;
}

/* With "p": the program has answered. */
static void done(int answered)
{
	paste_reset();
	frame('y', request, "p", answered);
}

void paste_wait(uint32_t id, int click)
{
	request = id;
	/* The client returns the ping to the root. Watch before reading focus,
	 * so a client that closes between the two operations cannot strand us. */
	watch(0x80000 | 0x400000 /* SubstructureNotify and PropertyChange */);
	target = click ? clicked() : focused();
	if (!target || !answers_ping(target)) {
		watch(0);
		target = 0;
		frame('y', id, NULL, 0);
		return;
	}
	ask();
}

/* The user presses a button at this pixel, or (without a place) a key for the
 * window manager, while we wait. Elsewhere than on the window that we wait
 * for: go on without it. What the user typed for it goes to it first. */
void paste_escape(const uint8_t *d, size_t n)
{
	if (!target) return;
	if (n == 4) {
		uint8_t r[16] = { 40 /* TranslateCoordinates */ }, *a;
		p32(r + 4, x->root), p32(r + 8, x->root), p16(r + 12, g16(d)), p16(r + 14, g16(d + 2));
		x11_send(x, r, sizeof r);
		uint32_t at = x11_reply(x, &a) ? g32(a + 8) : 0;
		free(a);
		if (at && (at == frame_of(target) || same(at, target))) return;
	}
	done(0);
}

/* Clipboard targets can use a hidden window from the client. */
static int same_client(uint32_t window)
{
	return same(target, window);
}

void paste_replied(uint32_t window)
{
	if (same_client(window)) ask();
}

int paste_event(const uint8_t e[32], uint32_t streaming)
{
	if (!target) return 0;
	int type = e[0] & 0x7f;
	if (type == 33 && e[1] == 32 && g32(e + 4) == x->root && g32(e + 8) == protocols &&
	    g32(e + 12) == ping && g32(e + 16) == stamp && g32(e + 20) == target) {
		/* INCR ends with an empty property. That write starts the final ping. */
		if (!same_client(streaming)) done(1);
		return 1;
	}
	if (type == 28 && g32(e + 4) == x->root && g32(e + 8) == active && focused() != target) done(0);
	/* A window went away. Ours? */
	else if ((type == 17 || type == 18) && g32(e + 4) == x->root && !managed(target)) done(0);
	return 0;
}
