/* SPDX-License-Identifier: 0BSD */
/* The clipboard: text of the page for the programs of X, and their text for
 * the page. A long text goes in parts (INCR), in both directions. */
#include "agent.h"

#include <stdlib.h>
#include <string.h>
#include <time.h>

/* One X request holds this much of a selection. */
#define PART 200000
#define MAX_TEXT (MAX_FRAME - HEAD)
#define PROPERTY_CHANGE 0x400000
/* A program that asked for a long text and does not take it. */
#define PATIENCE 10
#define PRIMARY 1

static struct x11 *X;
static uint8_t xfixes;
static uint32_t win, A_ASK, A_EXTENTS, A_SUPPORTED, A_CLIPBOARD, A_TARGETS, A_UTF8, A_PLAIN, A_PLAIN8, A_INCR, A_PROP[2];

/* The text that we own as the clipboard. */
static char *text;
static size_t text_len;
static int holds;
/* A paste of a long text: the window that reads it part by part. */
static struct { int on; uint32_t window, prop, target; size_t at, len; char *text; time_t last; } out;
/* A copy of a program: asked for, then all at once or part by part (on). One
 * at a time: a program that copies again meanwhile is asked again after it.
 * Two properties take turns, so a part of a copy that we gave up is not taken
 * for a part of the next one. */
static struct { int asked, on, spoiled, again, prop; uint32_t owner, time; size_t len; char *text; } in;

static time_t now(void)
{
	struct timespec t;
	clock_gettime(CLOCK_MONOTONIC, &t);
	return t.tv_sec;
}

static void change_property(uint32_t w, uint32_t prop, uint32_t type, int format, const void *d, size_t n)
{
	uint8_t r[24] = { 18, 0 };
	p32(r + 4, w), p32(r + 8, prop), p32(r + 12, type);
	r[16] = format;
	p32(r + 20, n / (format / 8));
	x11_send2(X, r, 24, d, n);
}

/* The events of a window that we want. */
static void listen_to(uint32_t w, uint32_t mask)
{
	uint8_t r[16] = { 2 };
	p32(r + 4, w), p32(r + 8, 0x800), p32(r + 12, mask);
	x11_send(X, r, 16);
}

static void out_end(void)
{
	if (!out.on) return;
	if (out.window != win) listen_to(out.window, 0);
	free(out.text);
	out.on = 0;
}

void clip_own(uint32_t id, const uint8_t *d, size_t n)
{
	char *t = must(malloc(n + 1));
	memcpy(t, d, n);
	free(text);
	text = t, text_len = n;
	uint8_t r[16] = { 22 };
	p32(r + 4, win), p32(r + 8, A_CLIPBOARD);
	x11_send(X, r, 16);
	holds = 1;
	/* A round trip: after it programs see the new owner. */
	x11_atom(X, "CLIPBOARD");
	frame('k', id, NULL, 0);
}

int clip_holds(void) { return holds; }
int clip_streams(void) { return out.on && now() - out.last <= PATIENCE; }

/* The selection of the middle button is ours when no program has it, and it is
 * empty. The editor asks for it in the middle of each click, and waits for the
 * answer in a loop that takes keys and answers pings: a letter then goes to
 * the place before the click. Its question comes to us before its answer to
 * the ping, so we ask it again after our answer (paste_replied).
 * The time says who was first, when a program takes it now. */
static void primary_own(uint32_t time)
{
	uint8_t r[16] = { 22 };
	p32(r + 4, win), p32(r + 8, PRIMARY), p32(r + 12, time);
	x11_send(X, r, 16);
}

static void primary_start(void)
{
	uint8_t r[8] = { 23 }, *a;
	p32(r + 4, PRIMARY);
	x11_send(X, r, 8);
	if (!x11_reply(X, &a)) return;
	if (!g32(a + 8)) primary_own(0);
	free(a);
}

static void answer(const uint8_t *e)
{
	uint32_t requestor = g32(e + 12), target = g32(e + 20), prop = g32(e + 24);
	if (!prop) prop = target;
	if (out.on && now() - out.last > PATIENCE) out_end();
	if (g32(e + 16) == PRIMARY) {
		if (target == A_UTF8) change_property(requestor, prop, target, 8, "", 0);
		else prop = 0;
	} else if (target == A_TARGETS) {
		uint32_t t[] = { A_TARGETS, A_UTF8, A_PLAIN8, A_PLAIN };
		change_property(requestor, prop, 4 /* ATOM */, 32, t, sizeof t);
	} else if (!text || (target != A_UTF8 && target != A_PLAIN && target != A_PLAIN8)) prop = 0;
	else if (text_len <= PART) change_property(requestor, prop, target, 8, text, text_len);
	/* One long paste at a time. The second program gets a clear no. */
	else if (out.on) prop = 0;
	else {
		uint32_t n = text_len;
		out.on = 1, out.window = requestor, out.prop = prop, out.target = target, out.at = 0, out.len = text_len, out.last = now();
		out.text = memcpy(must(malloc(text_len)), text, text_len);
		if (requestor != win) listen_to(requestor, PROPERTY_CHANGE);
		change_property(requestor, prop, A_INCR, 32, &n, 4);
	}
	uint8_t r[44] = { 25 };
	p32(r + 4, requestor);
	r[12] = 31; /* SelectionNotify */
	memcpy(r + 16, e + 4, 4);
	p32(r + 20, requestor), memcpy(r + 24, e + 16, 4), p32(r + 28, target), p32(r + 32, prop);
	x11_send(X, r, 44);
	paste_replied(requestor);
}

static void next_part(void)
{
	size_t n = out.len - out.at;
	if (n > PART) n = PART;
	change_property(out.window, out.prop, out.target, 8, out.text + out.at, n);
	out.at += n;
	out.last = now();
	if (!n) {
		paste_replied(out.window);
		out_end();
	}
}

static void ask(void)
{
	uint8_t r[24] = { 24 };
	in.asked = 1, in.on = in.again = 0, in.prop ^= 1;
	p32(r + 4, win), p32(r + 8, A_CLIPBOARD), p32(r + 12, A_UTF8), p32(r + 16, A_PROP[in.prop]), p32(r + 20, in.time);
	x11_send(X, r, 24);
}

static void in_end(void)
{
	in.asked = in.on = 0;
	if (in.again) ask();
}

/* A program owns the clipboard now, or nobody (0). */
static void new_owner(uint32_t owner, uint32_t time)
{
	int busy = in.asked || in.on;
	if (!owner || owner == win || page < 0) {
		in.asked = in.on = in.again = 0;
		return;
	}
	/* The text can take long. The page learns now that this copy came in time. */
	frame('n', 0, NULL, 0);
	in.time = time;
	if (busy && owner == in.owner) in.again = 1;
	else in.owner = owner, ask();
}

static void take_property(void)
{
	uint8_t r[24] = { 20, 1 }, *a;
	p32(r + 4, win), p32(r + 8, A_PROP[in.prop]), p32(r + 20, MAX_TEXT / 4 + 1);
	x11_send(X, r, 24);
	if (!x11_reply(X, &a)) return in_end();
	uint32_t type = g32(a + 8), more = g32(a + 12);
	size_t len = (size_t)g32(a + 16) * (a[1] ? a[1] / 8 : 1);
	if (type == A_INCR) in.on = 1, in.spoiled = 0, in.len = 0;
	else if (!in.on) {
		/* A text that is too long is not the text: the page keeps what it has, and says so. */
		if (more || len > MAX_TEXT) frame('o', 0, "long", 4);
		else frame('c', 0, a + 32, len);
		in_end();
	} else if (len) {
		if (more || in.len + len > MAX_TEXT) in.spoiled = 1;
		if (!in.spoiled) {
			in.text = must(realloc(in.text, in.len + len));
			memcpy(in.text + in.len, a + 32, len);
			in.len += len;
		}
	} else {
		if (in.spoiled) frame('o', 0, "long", 4);
		else frame('c', 0, in.text, in.len);
		in_end();
	}
	free(a);
}

/* The window manager can answer _NET_REQUEST_FRAME_EXTENTS. */
static int wm_answers(void)
{
	static int yes;
	uint8_t r[24] = { 20 }, *a;
	if (yes) return 1;
	p32(r + 4, X->root), p32(r + 8, A_SUPPORTED), p32(r + 12, 4 /* ATOM */), p32(r + 20, 1024);
	x11_send(X, r, 24);
	if (!x11_reply(X, &a)) return 0;
	uint32_t n = a[1] == 32 ? g32(a + 16) : 0;
	for (uint32_t i = 0; i < n; i++) yes |= g32(a + 32 + 4 * i) == A_ASK;
	free(a);
	return yes;
}

/* A window manager looks at each click before the program gets it, and a busy
 * one lets the keys run past meanwhile. It answers this question after all
 * that came before. Returns 0 when nobody will answer. */
static uint32_t wm_id;
static int wm_waits;
static enum client wm_client;
int wm_ask(uint32_t id, enum client client)
{
	uint8_t r[44] = { 25 };
	if (!wm_answers()) return 0;
	p32(r + 4, X->root), p32(r + 8, 0x180000 /* to the window manager */);
	r[12] = 33 /* ClientMessage */, r[13] = 32;
	p32(r + 16, win), p32(r + 20, A_ASK);
	x11_send(X, r, 44);
	wm_id = id, wm_waits = 1, wm_client = client;
	return 1;
}

int clip_event(const uint8_t e[32])
{
	int t = e[0] & 0x7f;
	if (t == 28 && g32(e + 4) == win && g32(e + 8) == A_EXTENTS) {
		if (wm_waits && !e[16]) {
			wm_waits = 0;
			if (wm_client) paste_wait(wm_id, wm_client == AFTER_CLICK);
			else frame('y', wm_id, NULL, 0);
		}
	} else if (paste_event(e, out.on ? out.window : 0)) return 1;
	else if (t == 29) {
		/* Another program has the clipboard now. */
		if (g32(e + 12) == A_CLIPBOARD) holds = 0;
	}
	else if (t == 30) answer(e);
	else if (t == 31) {
		uint32_t prop = g32(e + 20);
		if (!in.asked || (prop && prop != A_PROP[in.prop])) return 1;
		in.asked = 0;
		if (prop) take_property();
		else {
			/* A picture, or something else that is no text. */
			frame('o', 0, NULL, 0);
			in_end();
		}
	} else if (t == 28 && g32(e + 4) == win && g32(e + 8) == A_PROP[in.prop] && !e[16] && in.on) take_property();
	else if (t == 28 && out.on && g32(e + 4) == out.window && g32(e + 8) == out.prop && e[16] == 1) next_part();
	else if (X->xfixes_event && t == X->xfixes_event && g32(e + 12) == PRIMARY) {
		/* It was given back (no owner), or its window or program ended. */
		if (e[1] || !g32(e + 8)) primary_own(g32(e + 16));
	} else if (X->xfixes_event && t == X->xfixes_event) new_owner(g32(e + 8), g32(e + 16));
	else return 0;
	return 1;
}

void clip_start(struct x11 *x)
{
	uint8_t r[32] = { 1 }, *a;
	X = x;
	win = X->id_base | 1;
	p32(r + 4, win), p32(r + 8, X->root);
	p16(r + 16, 1), p16(r + 18, 1), p16(r + 22, 2 /* InputOnly */);
	x11_send(X, r, 32);
	listen_to(win, PROPERTY_CHANGE);
	A_CLIPBOARD = x11_atom(X, "CLIPBOARD"), A_TARGETS = x11_atom(X, "TARGETS"), A_UTF8 = x11_atom(X, "UTF8_STRING");
	A_PLAIN = x11_atom(X, "text/plain"), A_PLAIN8 = x11_atom(X, "text/plain;charset=utf-8");
	A_ASK = x11_atom(X, "_NET_REQUEST_FRAME_EXTENTS"), A_EXTENTS = x11_atom(X, "_NET_FRAME_EXTENTS"), A_SUPPORTED = x11_atom(X, "_NET_SUPPORTED");
	A_INCR = x11_atom(X, "INCR"), A_PROP[0] = x11_atom(X, "PODOS_CLIP_0"), A_PROP[1] = x11_atom(X, "PODOS_CLIP_1");
	X->xfixes_event = x11_extension(X, "XFIXES", &xfixes);
	if (!X->xfixes_event) return;
	uint8_t v[12] = { xfixes, 0 }, s[16] = { xfixes, 2 };
	p32(v + 4, 5);
	x11_send(X, v, 12);
	if (x11_reply(X, &a)) free(a);
	p32(s + 4, win), p32(s + 8, A_CLIPBOARD), p32(s + 12, 1);
	x11_send(X, s, 16);
	/* Also the end of its window and of its program. */
	uint8_t q[16] = { xfixes, 2 };
	p32(q + 4, win), p32(q + 8, PRIMARY), p32(q + 12, 7);
	x11_send(X, q, 16);
	primary_start();
}
