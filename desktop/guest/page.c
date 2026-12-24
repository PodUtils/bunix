/* SPDX-License-Identifier: 0BSD */
/* The stream to the page. The socket never blocks, so a page that does not
 * read cannot stop the clipboard of the programs. */
#include "agent.h"

#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>

/* A page that takes nothing for this long is gone. */
#define STUCK 30
/* Small answers can wait beside one long text and one part of a file. */
#define MAX_WAITING (2 * MAX_FRAME + (1 << 20))

int page = -1;
/* The page has greeted with our version. */
static int greeted;
static struct { uint8_t *b; size_t len, cap, at; } in, out;
static time_t progress;

static time_t now(void)
{
	struct timespec t;
	clock_gettime(CLOCK_MONOTONIC, &t);
	return t.tv_sec;
}

void *must(void *p)
{
	if (!p) {
		fprintf(stderr, "web-desktop-agent: no memory\n");
		exit(1);
	}
	return p;
}

void page_drop(void)
{
	if (page >= 0) close(page);
	page = -1;
	greeted = 0;
	in.len = out.len = out.at = 0;
	paste_reset();
	pointer_reset();
	files_reset();
	hid_reset();
}

void page_set(int fd)
{
	page_drop();
	fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK);
	page = fd;
	progress = now();
}

size_t page_waiting(void) { return out.len - out.at; }
int page_stuck(void) { return page >= 0 && page_waiting() && now() - progress > STUCK; }

static void append(const void *d, size_t n)
{
	if (!n) return;
	if (out.at && out.at == out.len) out.at = out.len = 0;
	if (out.len + n > out.cap) {
		memmove(out.b, out.b + out.at, out.len - out.at);
		out.len -= out.at, out.at = 0;
		if (out.len + n > out.cap) out.b = must(realloc(out.b, out.cap = (out.len + n) * 3 / 2));
	}
	memcpy(out.b + out.len, d, n);
	out.len += n;
}

void frame(char type, uint32_t id, const void *d, size_t n)
{
	uint8_t h[4 + HEAD];
	if (page < 0) return;
	if (page_waiting() + n > MAX_WAITING) return page_drop();
	if (!page_waiting()) progress = now();
	p32(h, n + HEAD);
	h[4] = type;
	p32(h + 5, id);
	append(h, sizeof h);
	append(d, n);
	page_write();
}

void page_write(void)
{
	while (page >= 0 && page_waiting()) {
		ssize_t r = send(page, out.b + out.at, page_waiting(), MSG_NOSIGNAL);
		if (r < 0 && errno == EINTR) continue;
		if (r < 0 && errno == EAGAIN) return;
		if (r <= 0) return page_drop();
		out.at += r;
		progress = now();
	}
}

void page_read(void)
{
	if (in.cap - in.len < 65536) in.b = must(realloc(in.b, in.cap = in.cap * 2 + 131072));
	ssize_t r = recv(page, in.b + in.len, in.cap - in.len, 0);
	if (r < 0 && (errno == EINTR || errno == EAGAIN)) return;
	if (r <= 0) return page_drop();
	in.len += r;
	size_t at = 0;
	while (page >= 0 && in.len - at >= 4) {
		size_t n = g32(in.b + at);
		if (n < HEAD || n > MAX_FRAME) return page_drop();
		if (in.len - at < 4 + n) break;
		const uint8_t *d = in.b + at + 4 + HEAD;
		char type = in.b[at + 4];
		uint32_t id = g32(in.b + at + 5);
		/* Nothing is done for a page of another version. */
		if (!greeted) {
			if (type != 'H' || n - HEAD != sizeof VERSION - 1 || memcmp(d, VERSION, n - HEAD)) return page_drop();
			greeted = 1;
		} else order(type, id, d, n - HEAD);
		at += 4 + n;
	}
	if (page < 0) return;
	memmove(in.b, in.b + at, in.len - at);
	in.len -= at;
	/* One long text must not hold its memory for ever. */
	if (!in.len && in.cap > 1 << 20) free(in.b), in.b = NULL, in.cap = 0;
}
