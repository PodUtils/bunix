// SPDX-License-Identifier: 0BSD
/* X can answer requests while its input thread still has a click to read.
 * Observe raw button events on the master pointer. Waiting for down before
 * sending up makes the two states distinguishable even for a quick tap. */
#include "agent.h"
#include <stdlib.h>

static uint8_t opcode, held[4], button, down;
static uint32_t request;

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
	uint8_t select[20] = { major, 46 };
	p32(select + 4, x->root), p16(select + 8, 1);
	p16(select + 12, 1 /* XIAllMasterDevices */), p16(select + 14, 1);
	p32(select + 16, (1u << 15) | (1u << 16));
	x11_send(x, select, sizeof select);
	opcode = major;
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
	if ((type != 15 && type != 16) || !b || b >= sizeof held) return 0;
	held[b] = type == 15;
	if (b != button || held[b] != down) return 0;
	*id = request;
	button = 0;
	return 1;
}
