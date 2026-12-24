// SPDX-License-Identifier: 0BSD
/* For input.ts, in the guest: a program takes the selection of the middle
 * button at the moment when the agent has seen that nobody has it. It must
 * keep it. This runs the code of the agent on a connection of its own, with
 * the real agent stopped. Exit code 0: each owner is the right one. */
#include "../guest/x11.h"

#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

static struct x11 app, agent;
static uint32_t app_win;
static int between;

static uint32_t owner(void)
{
	uint8_t q[8] = { 23 }, *a;
	p32(q + 4, 1);
	x11_send(&app, q, sizeof q);
	uint32_t w = x11_reply(&app, &a) ? g32(a + 8) : ~0u;
	free(a);
	return w;
}

static void claim(uint32_t w)
{
	uint8_t q[16] = { 22 };
	p32(q + 4, w), p32(q + 8, 1);
	x11_send(&app, q, sizeof q);
}

/* The request is on its way, and may have to wait in the server. */
static size_t after_reply(struct x11 *x, uint8_t **a)
{
	size_t n = x11_reply(x, a);
	if (between && n && !g32(*a + 8)) between = 0, claim(app_win), usleep(200000);
	return n;
}

#define x11_reply after_reply
#include "../guest/clip.c"
#undef x11_reply

static uint32_t window(struct x11 *x)
{
	uint8_t q[32] = { 1 };
	uint32_t w = x->id_base | 1;
	p32(q + 4, w), p32(q + 8, x->root);
	p16(q + 16, 1), p16(q + 18, 1), p16(q + 22, 2);
	x11_send(x, q, sizeof q);
	return w;
}

static int is(const char *what, uint32_t want)
{
	uint8_t *a, q[4] = { 43 }; /* GetInputFocus: all requests of the agent are done. */
	x11_send(&agent, q, sizeof q);
	x11_reply(&agent, &a);
	free(a);
	int ok = owner() == want;
	printf("%s: %s\n", what, ok ? "ok" : "WRONG");
	return ok;
}

int main(void)
{
	if (x11_open(&app) || x11_open(&agent)) return 2;
	X = &agent, win = window(X), app_win = window(&app);
	claim(0), owner();
	primary_own();
	int ok = is("nobody has it: the agent", win);
	claim(app_win), owner();
	primary_own();
	ok &= is("a program has it: the program", app_win);
	claim(0), owner();
	between = 1;
	primary_own();
	ok &= is("a program takes it in between: the program", app_win);
	return !ok;
}

/* What clip.c needs of the other files, and this test does not use. */
int page = -1;
void frame(char type, uint32_t id, const void *d, size_t n) { (void)type, (void)id, (void)d, (void)n; }
void paste_wait(uint32_t id, int click) { (void)id, (void)click; }
void paste_replied(uint32_t window) { (void)window; }
int paste_event(const uint8_t e[32], uint32_t streaming) { return (void)e, (void)streaming, 0; }
void *must(void *p) { return p ? p : (exit(2), p); }
