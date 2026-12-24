/* SPDX-License-Identifier: 0BSD */
#include "x11.h"

#include <errno.h>
#include <poll.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/uio.h>
#include <sys/un.h>
#include <unistd.h>

static void die(const char *what)
{
	fprintf(stderr, "web-desktop-agent: X: %s\n", what);
	exit(1);
}

static void write_all(int fd, struct iovec *v, int n)
{
	while (n) {
		ssize_t r = writev(fd, v, n);
		if (r < 0 && errno == EINTR) continue;
		if (r < 0 && errno == EAGAIN) {
			struct pollfd p = { fd, POLLOUT, 0 };
			poll(&p, 1, -1);
			continue;
		}
		if (r <= 0) die("the server is gone");
		while (n && (size_t)r >= v->iov_len) r -= v->iov_len, v++, n--;
		if (n) v->iov_base = (char *)v->iov_base + r, v->iov_len -= r;
	}
}

void x11_send2(struct x11 *x, void *req, size_t n, const void *data, size_t len)
{
	static const char zero[4];
	size_t pad = -len & 3;
	struct iovec v[3] = { { req, n }, { (void *)data, len }, { (void *)zero, pad } };
	p16((uint8_t *)req + 2, (n + len + pad) / 4);
	x->seq++;
	write_all(x->fd, v, 3);
}

void x11_send(struct x11 *x, void *req, size_t n) { x11_send2(x, req, n, NULL, 0); }

int x11_read(struct x11 *x)
{
	if (x->cap - x->len < 65536) {
		x->cap = x->cap * 2 + 131072;
		x->buf = realloc(x->buf, x->cap);
		if (!x->buf) die("no memory");
	}
	ssize_t r = read(x->fd, x->buf + x->len, x->cap - x->len);
	if (r < 0 && (errno == EINTR || errno == EAGAIN)) return 0;
	if (r <= 0) return -1;
	x->len += r;
	return 0;
}

/* The size of the message at `at`, or 0 when it is not complete. */
static size_t whole(struct x11 *x, size_t at)
{
	if (x->len - at < 32) return 0;
	uint8_t *m = x->buf + at;
	size_t n = 32 + (m[0] == 1 || (m[0] & 0x7f) == 35 ? 4 * (size_t)g32(m + 4) : 0);
	return x->len - at < n ? 0 : n;
}

static void cut(struct x11 *x, size_t at, size_t n)
{
	memmove(x->buf + at, x->buf + at + n, x->len - at - n);
	x->len -= n;
}

int x11_event(struct x11 *x, uint8_t ev[32])
{
	for (;;) {
		size_t n = whole(x, 0);
		if (!n) return 0;
		int event = x->buf[0] > 1;
		memcpy(ev, x->buf, 32);
		cut(x, 0, n);
		/* An error, or a reply that no one waits for: go on. */
		if (event) return 1;
	}
}

size_t x11_reply(struct x11 *x, uint8_t **reply)
{
	for (size_t at = 0;;) {
		size_t n = whole(x, at);
		if (!n) {
			struct pollfd p = { x->fd, POLLIN, 0 };
			poll(&p, 1, -1);
			if (x11_read(x)) die("the server is gone");
			continue;
		}
		uint8_t *m = x->buf + at;
		if (m[0] > 1 || g16(m + 2) != x->seq) {
			at += n;
			continue;
		}
		int ok = m[0] == 1;
		*reply = NULL;
		if (ok) {
			*reply = malloc(n);
			if (!*reply) die("no memory");
			memcpy(*reply, m, n);
		}
		cut(x, at, n);
		return ok ? n : 0;
	}
}

uint32_t x11_atom(struct x11 *x, const char *name)
{
	uint8_t r[8] = { 16 }, *a;
	p16(r + 4, strlen(name));
	x11_send2(x, r, 8, name, strlen(name));
	if (!x11_reply(x, &a)) return 0;
	uint32_t v = g32(a + 8);
	free(a);
	return v;
}

uint8_t x11_extension(struct x11 *x, const char *name, uint8_t *major)
{
	uint8_t r[8] = { 98 }, *a;
	p16(r + 4, strlen(name));
	x11_send2(x, r, 8, name, strlen(name));
	if (!x11_reply(x, &a)) return 0;
	uint8_t first = a[8] ? a[10] : 0;
	*major = a[9];
	free(a);
	return first;
}

int x11_depth(struct x11 *x, uint32_t visual)
{
	const uint8_t *s = x->screen;
	size_t at = 40;
	for (int i = 0; i < s[39] && at + 8 <= x->screen_len; i++) {
		int depth = s[at], n = g16(s + at + 2);
		at += 8;
		for (int v = 0; v < n && at + 24 <= x->screen_len; v++, at += 24)
			if (g32(s + at) == visual) return depth;
	}
	return 0;
}

int x11_open(struct x11 *x)
{
	const char *d = getenv("DISPLAY");
	struct sockaddr_un sa = { .sun_family = AF_UNIX };
	memset(x, 0, sizeof *x);
	if (!d || d[0] != ':') return fprintf(stderr, "web-desktop-agent: DISPLAY is not set\n"), -1;
	snprintf(sa.sun_path, sizeof sa.sun_path, "/tmp/.X11-unix/X%d", atoi(d + 1));
	x->fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
	if (x->fd < 0 || connect(x->fd, (void *)&sa, sizeof sa)) return perror("web-desktop-agent: X"), -1;
	uint8_t hello[12] = { 'l', 0, 11 };
	struct iovec v = { hello, 12 };
	write_all(x->fd, &v, 1);
	while (x->len < 8 || x->len < 8 + 4 * (size_t)g16(x->buf + 6))
		if (x11_read(x)) return fprintf(stderr, "web-desktop-agent: X refused the connection\n"), -1;
	uint8_t *s = x->buf;
	if (s[0] != 1) return fprintf(stderr, "web-desktop-agent: X refused the connection\n"), -1;
	x->id_base = g32(s + 12);
	x->id_mask = g32(s + 16);
	/* The first screen comes after the vendor's name and the pixmap formats. */
	size_t first = 40 + ((g16(s + 24) + 3) & ~3) + 8 * s[29], end = 8 + 4 * (size_t)g16(s + 6);
	if (first + 40 > end) return fprintf(stderr, "web-desktop-agent: X has no screen\n"), -1;
	x->root = g32(s + first);
	x->screen_len = end - first;
	x->screen = malloc(x->screen_len);
	if (!x->screen) die("no memory");
	memcpy(x->screen, s + first, x->screen_len);
	cut(x, 0, 8 + 4 * (size_t)g16(s + 6));
	return 0;
}
