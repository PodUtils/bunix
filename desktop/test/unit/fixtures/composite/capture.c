/* SPDX-License-Identifier: 0BSD */
/* Capture one mapped X window on a local display. Write BGRX rectangles.
 * Use the X11 connection from desktop/guest. See README.md for the format. */
#include "x11.h"
#include "runs.h"
#include <errno.h>
#include <poll.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

struct surface {
	struct x11 x;
	uint32_t pixmap, damage, region;
	uint16_t width, height;
	uint8_t composite, fixes, damage_op, damage_event;
};

static int version(struct x11 *x, const char *name, uint8_t *op,
                   uint8_t *event, uint32_t major, uint32_t minor)
{
	*op = 0;
	*event = x11_extension(x, name, op);
	if (!*op) return 0;
	uint8_t req[12] = { *op, 0 }, *reply;
	p32(req + 4, major);
	p32(req + 8, minor);
	x11_send(x, req, sizeof req);
	if (!x11_reply(x, &reply)) return 0;
	uint32_t got = g32(reply + 8);
	int ok = got > major || (got == major && g32(reply + 12) >= minor);
	free(reply);
	return ok;
}

static int bind_pixmap(struct surface *s, uint32_t window)
{
	struct x11 *x = &s->x;
	uint8_t name[12] = { s->composite, 6 };
	p32(name + 4, window);
	p32(name + 8, s->pixmap);
	x11_send(x, name, sizeof name);
	uint8_t geometry[8] = { 14 }, *reply;
	p32(geometry + 4, s->pixmap);
	x11_send(x, geometry, sizeof geometry);
	if (!x11_reply(x, &reply)) return 0;
	s->width = g16(reply + 16);
	s->height = g16(reply + 18);
	int ok = reply[1] == 24 && s->width && s->height && s->width <= 4096 &&
	         s->height <= 4096 && (uint32_t)s->width * s->height <= 4194304;
	free(reply);
	if (!ok) return 0;

	uint8_t damage[16] = { s->damage_op, 1 };
	p32(damage + 4, s->damage);
	p32(damage + 8, s->pixmap);
	damage[12] = 3; /* DamageReportNonEmpty */
	x11_send(x, damage, sizeof damage);
	return 1;
}

static int attach(struct surface *s, uint32_t window)
{
	struct x11 *x = &s->x;
	uint8_t unused;
	if (!version(x, "Composite", &s->composite, &unused, 0, 2) ||
	    !version(x, "XFIXES", &s->fixes, &unused, 2, 0) ||
	    !version(x, "DAMAGE", &s->damage_op, &s->damage_event, 1, 0)) return 0;

	uint8_t select[16] = { 2 };
	p32(select + 4, window);
	p32(select + 8, 1u << 11); /* CWEventMask */
	p32(select + 12, 1u << 17); /* StructureNotifyMask */
	x11_send(x, select, sizeof select);
	uint8_t redirect[12] = { s->composite, 1 };
	p32(redirect + 4, window);
	x11_send(x, redirect, sizeof redirect);
	s->pixmap = x->id_base | 1;
	s->damage = x->id_base | 2;
	s->region = x->id_base | 3;
	uint8_t region[8] = { s->fixes, 5 };
	p32(region + 4, s->region);
	x11_send(x, region, sizeof region);
	return bind_pixmap(s, window);
}

static int read_rows(struct surface *s, uint16_t x, uint16_t y, uint16_t w, uint16_t h, int packed)
{
	uint8_t req[20] = { 73, 2 }, *reply; /* GetImage, ZPixmap */
	p32(req + 4, s->pixmap);
	p16(req + 8, x);
	p16(req + 10, y);
	p16(req + 12, w);
	p16(req + 14, h);
	p32(req + 16, 0xffffff);
	x11_send(&s->x, req, sizeof req);
	size_t len = x11_reply(&s->x, &reply);
	if (!len) return 0;
	int ok = len == 32 + (size_t)w * h * 4 && reply[1] == 24 &&
	         (packed ? write_runs(reply + 32, (size_t)w * h) :
	          fwrite(reply + 32, 1, len - 32, stdout) == len - 32);
	free(reply);
	return ok;
}

static int rectangle(struct surface *s, uint16_t x, uint16_t y, uint16_t w, uint16_t h)
{
	if (!w || !h || x + w > s->width || y + h > s->height) return 0;
	int packed = (unsigned)w * h >= 4096;
	uint16_t header[4] = { x | (packed ? 0x8000 : 0), y, w, h };
	if (fwrite(header, sizeof header, 1, stdout) != 1) return 0;
	/* Bound each X reply, including the first picture after a resize. */
	unsigned rows = 65536u / (w * 4u);
	for (unsigned at = 0; at < h; at += rows) {
		unsigned remaining = h - at;
		if (!read_rows(s, x, y + at, w, remaining < rows ? remaining : rows, packed)) return 0;
	}
	return 1;
}

static int changes(struct surface *s)
{
	uint8_t subtract[16] = { s->damage_op, 3 };
	p32(subtract + 4, s->damage);
	p32(subtract + 12, s->region);
	x11_send(&s->x, subtract, sizeof subtract);
	uint8_t fetch[8] = { s->fixes, 19 }, *reply;
	p32(fetch + 4, s->region);
	x11_send(&s->x, fetch, sizeof fetch);
	size_t len = x11_reply(&s->x, &reply);
	if (!len) return 0;
	int ok = (len - 32) % 8 == 0;
	/* A large number of round trips costs more than one full image. */
	if ((len - 32) / 8 > 64) ok = rectangle(s, 0, 0, s->width, s->height);
	else for (size_t at = 32; ok && at < len; at += 8) {
		uint8_t *r = reply + at;
		ok = rectangle(s, g16(r), g16(r + 2), g16(r + 4), g16(r + 6));
	}
	free(reply);
	return ok && fflush(stdout) == 0;
}

static int resize(struct surface *s, uint32_t window)
{
	uint8_t destroy[8] = { s->damage_op, 2 };
	p32(destroy + 4, s->damage);
	x11_send(&s->x, destroy, sizeof destroy);
	uint8_t release[8] = { 54 }; /* FreePixmap */
	p32(release + 4, s->pixmap);
	x11_send(&s->x, release, sizeof release);
	if (!bind_pixmap(s, window)) return 0;
	uint8_t reset[8] = { 0 };
	return fwrite(reset, 1, sizeof reset, stdout) == sizeof reset &&
	       rectangle(s, 0, 0, s->width, s->height) && fflush(stdout) == 0;
}

int main(int argc, char **argv)
{
	if (argc != 2) {
		fputs("Usage: capture WINDOW\n", stderr);
		return 2;
	}
	char *end;
	unsigned long id = strtoul(argv[1], &end, 0);
	if (!id || id > UINT32_MAX || *end || errno) return 2;
	struct surface s = { 0 };
	if (x11_open(&s.x) || !attach(&s, id)) {
		fputs("Cannot capture this X window.\n", stderr);
		return 1;
	}
	if (!rectangle(&s, 0, 0, s.width, s.height) || fflush(stdout)) return 1;
	for (;;) {
		uint8_t event[32];
		while (x11_event(&s.x, event)) {
			if ((event[0] == 17 || event[0] == 18) && g32(event + 8) == id) return 0;
			if (event[0] == 22 && g32(event + 8) == id) {
				unsigned border = 2u * g16(event + 24);
				if (g16(event + 20) + border != s.width ||
				    g16(event + 22) + border != s.height) {
					if (!resize(&s, id)) return 1;
				}
			}
			if (event[0] == s.damage_event && g32(event + 8) == s.damage &&
			    !changes(&s)) return 1;
		}
		struct pollfd p = { s.x.fd, POLLIN, 0 };
		if (poll(&p, 1, -1) < 0) {
			if (errno == EINTR) continue;
			return 1;
		}
		if (x11_read(&s.x)) return 1;
	}
}
