// SPDX-License-Identifier: 0BSD
/* A touch screen and a pen, as HID devices that this program makes with
 * /dev/uhid. The kernel's own devices of the page have none of them. X finds each one by itself; the page uses it when X has
 * opened it, and the pointer until then. */
#include "agent.h"

#include <errno.h>
#include <fcntl.h>
#include <linux/uhid.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

enum { TOUCH, PEN, KINDS };
#define FINGERS 10

#define LE16(v) (v) & 0xff, (v) >> 8
/* X and Y, 0 to 32767. The size says 10 units for one mm (cm, exponent -2): no
 * page tells the size of its screen, and libinput wants one for its limits. */
#define PLACE(usage, mm) \
	0x05, 0x01, 0x09, usage, 0x15, 0x00, 0x26, LE16(32767), 0x35, 0x00, 0x46, LE16(mm * 10), 0x55, 0x0e, 0x65, 0x11, \
	0x75, 0x10, 0x95, 0x01, 0x81, 0x02, 0x45, 0x00, 0x55, 0x00, 0x65, 0x00
/* One finger in each report. The first report of a frame says how many fingers it has. */
static const uint8_t touch[] = {
	0x05, 0x0d, 0x09, 0x04, 0xa1, 0x01, 0x85, 0x01, 0x09, 0x22, 0xa1, 0x02,
	0x09, 0x42, 0x15, 0x00, 0x25, 0x01, 0x75, 0x01, 0x95, 0x01, 0x81, 0x02, 0x75, 0x07, 0x81, 0x03,
	0x09, 0x51, 0x25, 0x7f, 0x75, 0x08, 0x81, 0x02, PLACE(0x30, 300), PLACE(0x31, 190), 0xc0,
	0x05, 0x0d, 0x09, 0x54, 0x25, 0x7f, 0x75, 0x08, 0x95, 0x01, 0x81, 0x02,
	0x85, 0x02, 0x09, 0x55, 0x25, FINGERS, 0xb1, 0x02, 0xc0,
};
/* For a kernel without hid-multitouch: one finger. */
static const uint8_t finger[] = {
	0x05, 0x0d, 0x09, 0x04, 0xa1, 0x01, 0x85, 0x01, 0x09, 0x22, 0xa1, 0x02,
	0x09, 0x42, 0x15, 0x00, 0x25, 0x01, 0x75, 0x01, 0x95, 0x01, 0x81, 0x02, 0x75, 0x07, 0x81, 0x03,
	PLACE(0x30, 300), PLACE(0x31, 190), 0xc0, 0xc0,
};
static const uint8_t pen[] = {
	0x05, 0x0d, 0x09, 0x02, 0xa1, 0x01, 0x09, 0x20, 0xa1, 0x00,
	0x09, 0x32, 0x09, 0x42, 0x09, 0x44, 0x09, 0x3c, 0x09, 0x45, 0x15, 0x00, 0x25, 0x01, 0x75, 0x01, 0x95, 0x05, 0x81, 0x02, 0x95, 0x03, 0x81, 0x03,
	PLACE(0x30, 300), PLACE(0x31, 190),
	0x05, 0x0d, 0x09, 0x30, 0x26, LE16(4095), 0x75, 0x10, 0x95, 0x01, 0x81, 0x02,
	0x09, 0x3d, 0x09, 0x3e, 0x15, 0xa6, 0x25, 0x5a, 0x35, 0xa6, 0x45, 0x5a, 0x65, 0x14, 0x75, 0x08, 0x95, 0x02, 0x81, 0x02,
	0xc0, 0xc0,
};

static int fd[KINDS] = { -1, -1 }, many;
/* The kinds that X reads. */
static uint8_t opened;
static struct { uint8_t id, down; uint8_t at[4]; } fingers[FINGERS];

int hid_can(void) { return !access("/dev/uhid", W_OK); }
int hid_fd(int i) { return i < KINDS ? fd[i] : -1; }

void hid_tell(void)
{
	if (opened) frame('i', 0, &opened, 1);
}

static void make(int kind)
{
	static const struct { const char *name; const uint8_t *d; size_t n; } what[] = {
		/* GTK looks for "pen" in the names. */
		{ "web touch screen", touch, sizeof touch }, { "web pen", pen, sizeof pen },
	};
	struct uhid_event e = { .type = UHID_CREATE2 };
	const uint8_t *d = what[kind].d;
	size_t n = what[kind].n;
	if (fd[kind] >= 0) return;
	if (kind == TOUCH && !(many = !access("/sys/bus/hid/drivers/hid-multitouch", F_OK))) d = finger, n = sizeof finger;
	strcpy((char *)e.u.create2.name, what[kind].name);
	memcpy(e.u.create2.rd_data, d, n);
	e.u.create2.rd_size = n;
	e.u.create2.bus = 6 /* BUS_VIRTUAL */;
	e.u.create2.vendor = 0x6b77;
	e.u.create2.product = 0x10 + kind;
	int f = open("/dev/uhid", O_RDWR | O_CLOEXEC | O_NONBLOCK);
	if (f < 0) return perror("web-desktop-agent: uhid");
	if (write(f, &e, sizeof e) < 0) perror("web-desktop-agent: uhid"), close(f);
	else fd[kind] = f;
}

static void report(int kind, const uint8_t *d, size_t n)
{
	struct uhid_event e = { .type = UHID_INPUT2 };
	if (fd[kind] < 0) return;
	e.u.input2.size = n;
	memcpy(e.u.input2.data, d, n);
	if (write(fd[kind], &e, offsetof(struct uhid_event, u.input2.data) + n) < 0) perror("web-desktop-agent: uhid");
}

/* The kernel asks and tells. Without an answer its driver waits 5 seconds. */
void hid_read(int kind)
{
	struct uhid_event e, a = { 0 };
	while (read(fd[kind], &e, sizeof e) > 0) {
		uint8_t was = opened;
		if (e.type == UHID_OPEN) opened |= 1 << kind;
		else if (e.type == UHID_CLOSE) opened &= ~(1 << kind);
		else if (e.type == UHID_GET_REPORT) {
			a.type = UHID_GET_REPORT_REPLY;
			a.u.get_report_reply.id = e.u.get_report.id;
			if (kind == TOUCH) {
				a.u.get_report_reply.size = 2;
				a.u.get_report_reply.data[0] = e.u.get_report.rnum;
				a.u.get_report_reply.data[1] = FINGERS;
			} else a.u.get_report_reply.size = 1;
			if (write(fd[kind], &a, sizeof a) < 0) perror("web-desktop-agent: uhid");
		} else if (e.type == UHID_SET_REPORT) {
			a.type = UHID_SET_REPORT_REPLY;
			a.u.set_report_reply.id = e.u.set_report.id;
			a.u.set_report_reply.err = 0;
			if (write(fd[kind], &a, sizeof a) < 0) perror("web-desktop-agent: uhid");
		}
		if (opened != was) frame('i', 0, &opened, 1);
	}
}

/* All fingers of the page: ID X Y each. Who is not in the list has left. */
static void touching(const uint8_t *d, size_t n)
{
	uint8_t seen[FINGERS] = { 0 };
	int count = 0;
	for (; n >= 5; d += 5, n -= 5) {
		int i, free = -1;
		for (i = 0; i < FINGERS && !(fingers[i].down && fingers[i].id == d[0]); i++)
			if (!fingers[i].down && !seen[i] && free < 0) free = i;
		if (i == FINGERS && (i = free) < 0) continue;
		fingers[i].id = d[0];
		memcpy(fingers[i].at, d + 1, 4);
		seen[i] = 1;
	}
	for (int i = 0; i < FINGERS; i++) count += seen[i] || fingers[i].down;
	for (int i = 0; i < FINGERS; i++) {
		if (!seen[i] && !fingers[i].down) continue;
		uint8_t r[8] = { 1, seen[i], i, 0, 0, 0, 0, count };
		memcpy(r + 3, fingers[i].at, 4);
		fingers[i].down = seen[i];
		if (many) report(TOUCH, r, sizeof r);
		else if (!i) {
			uint8_t one[6] = { 1, seen[i] };
			memcpy(one + 2, fingers[i].at, 4);
			report(TOUCH, one, sizeof one);
		}
		count = 0;
	}
}

static const uint8_t *last_pen(const uint8_t *d)
{
	static uint8_t p[9];
	if (d) memcpy(p, d, sizeof p);
	return p;
}

void hid_order(const uint8_t *d, size_t n)
{
	if (!n) return;
	switch (d[0]) {
	case 'd':
		for (int i = 0; n == 2 && i < KINDS; i++) if (d[1] >> i & 1) make(i);
		break;
	case 't': touching(d + 1, n - 1); break;
	case 'p': if (n == 10) report(PEN, last_pen(d + 1), 9); break;
	}
}

/* The page is gone: no finger and no pen stays on the screen. */
void hid_reset(void)
{
	touching(NULL, 0);
	if (last_pen(NULL)[0]) {
		uint8_t r[9];
		memcpy(r, last_pen(NULL), 9);
		r[0] = r[5] = r[6] = 0;
		report(PEN, last_pen(r), 9);
	}
}
