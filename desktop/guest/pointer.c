// SPDX-License-Identifier: 0BSD
/* X can answer requests while its input thread still has a click to read.
 * Observe raw button events on the master pointer. Waiting for down before
 * sending up makes the two states distinguishable even for a quick tap. */
#include "agent.h"
#include <stdlib.h>
#include <string.h>

static uint8_t opcode, held[4], button, down;
static uint32_t request;
static struct x11 *server;

void pointer_start(struct x11 *x)
{
	uint8_t major = 0, *a;
	x11_extension(x, "XInputExtension", &major);
	if (!major) return;
	uint8_t version[8] = { major, 47 };
	p16(version + 4, 2), p16(version + 6, 1);
	x11_send(x, version, sizeof version);
	if (!x11_reply(x, &a)) return;
	int ready = g16(a + 8) > 2 || (g16(a + 8) == 2 && g16(a + 10) >= 1);
	free(a);
	if (!ready) return;
	uint8_t select[28] = { major, 46 };
	p32(select + 4, x->root), p16(select + 8, 2);
	p16(select + 12, 1 /* XIAllMasterDevices */), p16(select + 14, 1);
	p32(select + 16, (1u << 15) | (1u << 16));
	p16(select + 20, 0 /* XIAllDevices */), p16(select + 22, 1);
	p32(select + 24, 1u << 11 /* XI_HierarchyChanged */);
	x11_send(x, select, sizeof select);
	opcode = major, server = x;
	fingers_enabled(0);
}

/* Which of our devices for touch and pen does X read? */
void pointer_devices(void)
{
	struct x11 *x = server;
	if (!x) return;
	uint8_t ask[8] = { opcode, 48 /* XIQueryDevice, all */ }, *a, kinds = 0;
	x11_send(x, ask, sizeof ask);
	size_t n = x11_reply(x, &a);
	if (!n) return;
	const uint8_t *d = a + 32, *end = a + n;
	for (int many = g16(a + 8); many > 0 && end - d >= 12; many--) {
		int classes = g16(d + 6), on = d[10];
		size_t name = g16(d + 8), padded = (name + 3) & ~(size_t)3;
		if ((size_t)(end - d) < 12 + padded) break;
		/* The kernel and X put more words behind the name. */
		if (on && name >= strlen(TOUCH_NAME) && !memcmp(d + 12, TOUCH_NAME, strlen(TOUCH_NAME))) kinds |= 1;
		if (on && name >= strlen(PEN_NAME) && !memcmp(d + 12, PEN_NAME, strlen(PEN_NAME))) kinds |= d[12 + name - 1] == ')' ? PEN_TOOL : 2;
		for (d += 12 + padded; classes > 0 && end - d >= 4; classes--) {
			size_t size = 4 * (size_t)g16(d + 2);
			d = !size || (size_t)(end - d) < size ? end : d + size;
		}
	}
	free(a);
	fingers_enabled(kinds);
}

int pointer_wait(uint32_t id, uint8_t b, uint8_t pressed)
{
	if (!opcode || !b || b >= sizeof held || held[b] == pressed) return 0;
	button = b, down = pressed, request = id;
	return 1;
}

void pointer_reset(void)
{
	button = 0;
}

int pointer_event(const uint8_t e[32], uint32_t *id)
{
	if ((e[0] & 0x7f) != 35 || e[1] != opcode) return 0;
	uint16_t type = g16(e + 8);
	uint32_t b = g32(e + 16);
	/* A device left its place, or X switched one on or off. */
	if (type == 11 && b & (1u << 3 | 1u << 6 | 1u << 7)) return pointer_devices(), 0;
	if ((type != 15 && type != 16) || !b || b >= sizeof held) return 0;
	held[b] = type == 15;
	if (b != button || held[b] != down) return 0;
	*id = request;
	button = 0;
	return 1;
}
