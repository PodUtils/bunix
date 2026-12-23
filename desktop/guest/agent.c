/* SPDX-License-Identifier: 0BSD */
/* The desktop agent of the web machine: it joins the X session with the page
 * that shows it. The page connects to it over vsock, and connects again after
 * each restore of a snapshot.
 *
 *   web-desktop-agent [serve [HELPER]]  serve the page, until X ends
 *   web-desktop-agent send FILE...      give files to the page, which saves
 *                                       them on the PC of the user
 *   web-desktop-agent settings          the page shows its settings
 *   web-desktop-agent ready DISPLAY     wait until the X server answers, at
 *                                       most 60 seconds
 *
 * It needs DISPLAY, HOME and XDG_RUNTIME_DIR, and no init system, no D-Bus
 * and no other program of a distribution. It does: the clipboard (text, both
 * ways) and files into ~/Downloads and out. With a HELPER it runs that
 * program for a new size of the screen ("size W H DPI"), a keyboard layout
 * ("layout NAME VARIANT") and a change of the display ("hotplug").
 * src/agent.ts has the frames, and test/agent.ts tests both sides together.
 * Exit codes: 0 done, 1 a fault, 64 usage. */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <linux/vm_sockets.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>

#include "x11.h"

#define PORT 1030
#define VERSION "1"
#define MAX_FRAME (16 << 20)
/* A frame after its length: type, number of the request, data. */
#define HEAD 5
/* One X request holds this much of a selection; more goes in parts (INCR). */
#define PART 200000

static struct x11 X;
static uint8_t xfixes, randr;
static uint32_t win, A_CLIPBOARD, A_TARGETS, A_UTF8, A_PLAIN, A_PLAIN8, A_INCR, A_PROP;

static const char *helper_path;
static int page = -1;
static uint8_t *in;
static size_t in_len, in_cap;

/* The text that we own as the clipboard. */
static char *clip;
static size_t clip_len;
/* A paste of a large text: the window that reads it part by part. */
static struct { uint32_t window, prop, target; size_t at; char *text; size_t len; int on; } out;
/* A copy of a program that comes part by part. */
static struct { char *text; size_t len; int on; } incoming;

static struct { int fd; uint32_t id; char part[600], name[256]; } file = { .fd = -1 };

static void drop_page(void)
{
	if (page >= 0) close(page);
	page = -1;
	in_len = 0;
	if (file.fd >= 0) close(file.fd), unlink(file.part), file.fd = -1;
}

/* Blocks when the page takes nothing: a file goes at the speed of the page. */
static void put(const void *d, size_t n)
{
	const char *p = d;
	while (n && page >= 0) {
		ssize_t r = send(page, p, n, MSG_NOSIGNAL);
		if (r < 0 && errno == EINTR) continue;
		if (r <= 0) return drop_page();
		p += r, n -= r;
	}
}

static void frame(char type, uint32_t id, const void *d, size_t n)
{
	uint8_t h[4 + HEAD];
	p32(h, n + HEAD);
	h[4] = type;
	p32(h + 5, id);
	put(h, sizeof h);
	put(d, n);
}

static void helper(char *argv[])
{
	if (!helper_path) return;
	argv[0] = (char *)helper_path;
	if (fork()) return;
	signal(SIGCHLD, SIG_DFL);
	setsid();
	execv(helper_path, argv);
	_exit(127);
}

/* --- the clipboard ------------------------------------------------------- */

static void own(uint32_t id, const uint8_t *d, size_t n)
{
	free(clip);
	clip = malloc(n + 1);
	memcpy(clip, d, n);
	clip_len = n;
	uint8_t r[16] = { 22 };
	p32(r + 4, win), p32(r + 8, A_CLIPBOARD);
	x11_send(&X, r, 16);
	/* A round trip: after it programs see the new owner. */
	x11_atom(&X, "CLIPBOARD");
	frame('k', id, NULL, 0);
}

static void change_property(uint32_t w, uint32_t prop, uint32_t type, int format, const void *d, size_t n)
{
	uint8_t r[24] = { 18, 0 };
	p32(r + 4, w), p32(r + 8, prop), p32(r + 12, type);
	r[16] = format;
	p32(r + 20, n / (format / 8));
	x11_send2(&X, r, 24, d, n);
}

/* The window gets this mask of events of ours: 0x400000 is PropertyChange. */
static void listen_to(uint32_t w, uint32_t mask)
{
	uint8_t r[16] = { 2 };
	p32(r + 4, w), p32(r + 8, 0x800), p32(r + 12, mask);
	x11_send(&X, r, 16);
}

static void answer(const uint8_t *e)
{
	uint32_t requestor = g32(e + 12), target = g32(e + 20), prop = g32(e + 24);
	if (!prop) prop = target;
	if (target == A_TARGETS) {
		uint32_t t[] = { A_TARGETS, A_UTF8, A_PLAIN8, A_PLAIN };
		change_property(requestor, prop, 4 /* ATOM */, 32, t, sizeof t);
	} else if (clip && (target == A_UTF8 || target == A_PLAIN || target == A_PLAIN8)) {
		if (clip_len <= PART) change_property(requestor, prop, target, 8, clip, clip_len);
		else {
			uint32_t n = clip_len;
			if (out.on) free(out.text);
			out.window = requestor, out.prop = prop, out.target = target, out.at = 0, out.on = 1;
			out.text = memcpy(malloc(clip_len), clip, clip_len), out.len = clip_len;
			listen_to(requestor, 0x400000);
			change_property(requestor, prop, A_INCR, 32, &n, 4);
		}
	} else prop = 0;
	uint8_t r[44] = { 25 };
	p32(r + 4, requestor);
	r[12] = 31; /* SelectionNotify */
	memcpy(r + 16, e + 4, 4);
	p32(r + 20, requestor), memcpy(r + 24, e + 16, 4), p32(r + 28, target), p32(r + 32, prop);
	x11_send(&X, r, 44);
}

static void next_part(void)
{
	size_t n = out.len - out.at;
	if (n > PART) n = PART;
	change_property(out.window, out.prop, out.target, 8, out.text + out.at, n);
	out.at += n;
	if (n) return;
	listen_to(out.window, 0);
	free(out.text);
	out.on = 0;
}

static void take_property(void)
{
	uint8_t r[24] = { 20, 1 }, *a;
	p32(r + 4, win), p32(r + 8, A_PROP), p32(r + 20, MAX_FRAME / 4);
	x11_send(&X, r, 24);
	size_t n = x11_reply(&X, &a);
	if (!n) return;
	uint32_t type = g32(a + 8);
	size_t len = (size_t)g32(a + 16) * (a[1] ? a[1] / 8 : 1);
	if (type == A_INCR) incoming.on = 1, incoming.len = 0;
	else if (incoming.on) {
		if (len && incoming.len + len < MAX_FRAME) {
			incoming.text = realloc(incoming.text, incoming.len + len);
			memcpy(incoming.text + incoming.len, a + 32, len);
			incoming.len += len;
		} else {
			if (!len) frame('c', 0, incoming.text, incoming.len);
			incoming.on = 0;
		}
	} else if (len) frame('c', 0, a + 32, len);
	free(a);
}

static void x_events(void)
{
	uint8_t e[32];
	while (x11_event(&X, e)) {
		int t = e[0] & 0x7f;
		if (t == 30) answer(e);
		else if (t == 31 && g32(e + 20)) take_property();
		else if (t == 28 && g32(e + 4) == win && g32(e + 8) == A_PROP && !e[16] && incoming.on) take_property();
		else if (t == 28 && out.on && g32(e + 4) == out.window && g32(e + 8) == out.prop && e[16] == 1) next_part();
		else if (X.xfixes_event && t == X.xfixes_event && g32(e + 8) && g32(e + 8) != win && page >= 0) {
			uint8_t r[24] = { 24 };
			p32(r + 4, win), p32(r + 8, A_CLIPBOARD), p32(r + 12, A_UTF8), p32(r + 16, A_PROP);
			memcpy(r + 20, e + 16, 4);
			x11_send(&X, r, 24);
		} else if (X.randr_event && t == X.randr_event + 1) helper((char *[]){ NULL, "hotplug", NULL });
	}
}

static void x_start(void)
{
	uint8_t r[32] = { 1 }, *a;
	if (x11_open(&X)) exit(1);
	win = X.id_base | 1;
	p32(r + 4, win), p32(r + 8, X.root);
	p16(r + 16, 1), p16(r + 18, 1), p16(r + 22, 2 /* InputOnly */);
	x11_send(&X, r, 32);
	listen_to(win, 0x400000);
	A_CLIPBOARD = x11_atom(&X, "CLIPBOARD"), A_TARGETS = x11_atom(&X, "TARGETS"), A_UTF8 = x11_atom(&X, "UTF8_STRING");
	A_PLAIN = x11_atom(&X, "text/plain"), A_PLAIN8 = x11_atom(&X, "text/plain;charset=utf-8");
	A_INCR = x11_atom(&X, "INCR"), A_PROP = x11_atom(&X, "PODOS_CLIP");
	X.xfixes_event = x11_extension(&X, "XFIXES", &xfixes);
	if (X.xfixes_event) {
		uint8_t v[12] = { xfixes, 0 }, s[16] = { xfixes, 2 };
		p32(v + 4, 5);
		x11_send(&X, v, 12);
		if (x11_reply(&X, &a)) free(a);
		p32(s + 4, win), p32(s + 8, A_CLIPBOARD), p32(s + 12, 1);
		x11_send(&X, s, 16);
	}
	X.randr_event = x11_extension(&X, "RANDR", &randr);
	if (X.randr_event) {
		uint8_t s[12] = { randr, 4 };
		p32(s + 4, X.root), p16(s + 8, 4 /* OutputChange */);
		x11_send(&X, s, 12);
	}
}

/* --- files ---------------------------------------------------------------- */

static void fail(const char *why)
{
	frame('x', file.id, why, strlen(why));
	if (file.fd >= 0) close(file.fd), unlink(file.part);
	file.fd = -1;
}

static void file_begin(uint32_t id, const uint8_t *d, size_t n)
{
	/* A page that begins another file gave the last one up. */
	if (file.fd >= 0) close(file.fd), unlink(file.part), file.fd = -1;
	file.id = id;
	const char *home = getenv("HOME");
	size_t k = 0;
	for (size_t i = 0; i < n && k < 200; i++)
		if (d[i] >= 32 && d[i] != '/' && d[i] != 127) file.name[k++] = d[i];
	file.name[k] = 0;
	if (!k || file.name[0] == '.') snprintf(file.name, sizeof file.name, "file");
	snprintf(file.part, sizeof file.part, "%s/Downloads", home ? home : "/tmp");
	mkdir(file.part, 0755);
	snprintf(file.part, sizeof file.part, "%s/Downloads/.%s.part", home ? home : "/tmp", file.name);
	file.fd = open(file.part, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0644);
	if (file.fd < 0) fail(strerror(errno));
}

static void file_data(uint32_t id, const uint8_t *d, size_t n)
{
	if (file.fd < 0 || id != file.id) return;
	for (size_t at = 0; at < n;) {
		ssize_t r = write(file.fd, d + at, n - at);
		if (r < 0 && errno == EINTR) continue;
		if (r < 0) return fail(strerror(errno));
		at += r;
	}
	frame('a', id, NULL, 0);
}

static void file_end(uint32_t id)
{
	char path[640];
	if (file.fd < 0 || id != file.id) return;
	const char *dir = getenv("HOME"), *dot = strrchr(file.name, '.');
	int stem = dot && dot != file.name ? (int)(dot - file.name) : (int)strlen(file.name);
	int made = 0;
	for (int i = 1; i < 1000 && !made; i++) {
		if (i == 1) snprintf(path, sizeof path, "%s/Downloads/%s", dir ? dir : "/tmp", file.name);
		else snprintf(path, sizeof path, "%s/Downloads/%.*s (%d)%s", dir ? dir : "/tmp", stem, file.name, i, file.name + stem);
		made = !link(file.part, path);
		if (!made && errno != EEXIST) return fail(strerror(errno));
	}
	if (!made) return fail("too many files of this name");
	unlink(file.part);
	close(file.fd);
	file.fd = -1;
	frame('p', id, path, strlen(path));
}

static void give(const char *name, int fd)
{
	static char b[65536];
	static uint32_t id;
	const char *base = strrchr(name, '/');
	base = base ? base + 1 : name;
	frame('f', ++id, base, strlen(base));
	for (ssize_t r; page >= 0 && (r = read(fd, b, sizeof b)) > 0;) frame('d', id, b, r);
	frame('e', id, NULL, 0);
}

/* --- the page ------------------------------------------------------------- */

static void words(char type, uint8_t *d, size_t n)
{
	char s[128], *v[6] = { NULL, type == 'S' ? "size" : "layout" };
	int c = 2;
	if (n >= sizeof s) return;
	memcpy(s, d, n);
	s[n] = 0;
	for (char *w = strtok(s, " "); w && c < 5; w = strtok(NULL, " ")) v[c++] = w;
	v[c] = NULL;
	helper(v);
}

static void from_page(void)
{
	if (in_cap - in_len < 65536) in = realloc(in, in_cap = in_cap * 2 + 131072);
	ssize_t r = recv(page, in + in_len, in_cap - in_len, MSG_DONTWAIT);
	if (r < 0 && (errno == EINTR || errno == EAGAIN)) return;
	if (r <= 0) return drop_page();
	in_len += r;
	size_t at = 0;
	while (page >= 0 && in_len - at >= 4) {
		size_t n = g32(in + at);
		if (n < HEAD || n > MAX_FRAME) return drop_page();
		if (in_len - at < 4 + n) break;
		uint8_t *d = in + at + 4 + HEAD;
		uint32_t id = g32(in + at + 5);
		switch (in[at + 4]) {
		case 'C': own(id, d, n - HEAD); break;
		case 'S': case 'K': words(in[at + 4], d, n - HEAD); break;
		case 'F': file_begin(id, d, n - HEAD); break;
		case 'D': file_data(id, d, n - HEAD); break;
		case 'E': file_end(id); break;
		}
		at += 4 + n;
	}
	if (page < 0) return;
	memmove(in, in + at, in_len - at);
	in_len -= at;
}

static struct sockaddr_un local(void)
{
	struct sockaddr_un a = { .sun_family = AF_UNIX };
	const char *d = getenv("XDG_RUNTIME_DIR");
	snprintf(a.sun_path, sizeof a.sun_path, "%s/web-desktop.sock", d ? d : "/tmp");
	return a;
}

/* A program gives a file: its name and an open descriptor. */
static void from_program(int s)
{
	int c = accept4(s, NULL, NULL, SOCK_CLOEXEC), fd = -1;
	if (c < 0) return;
	char name[1024], ctl[CMSG_SPACE(sizeof(int))];
	for (;;) {
		struct iovec v = { name, sizeof name - 1 };
		struct msghdr m = { .msg_iov = &v, .msg_iovlen = 1, .msg_control = ctl, .msg_controllen = sizeof ctl };
		ssize_t r = recvmsg(c, &m, MSG_CMSG_CLOEXEC);
		struct cmsghdr *h = r > 0 ? CMSG_FIRSTHDR(&m) : NULL;
		if (r > 0 && !h) {
			/* A word without a file: "settings". */
			frame('s', 0, name, r);
			send(c, page >= 0 ? "y" : "n", 1, MSG_NOSIGNAL);
			break;
		}
		if (!h || h->cmsg_type != SCM_RIGHTS) break;
		memcpy(&fd, CMSG_DATA(h), sizeof fd);
		name[r] = 0;
		if (page >= 0) give(name, fd);
		close(fd);
		if (send(c, page >= 0 ? "y" : "n", 1, MSG_NOSIGNAL) != 1) break;
	}
	close(c);
}

static int send_files(int n, char **names)
{
	struct sockaddr_un a = local();
	int s = socket(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC, 0), rc = 0;
	if (connect(s, (void *)&a, sizeof a)) return fprintf(stderr, "web-desktop-agent: the desktop does not run\n"), 1;
	for (int i = 0; i < n; i++) {
		struct stat st;
		int fd = open(names[i], O_RDONLY | O_CLOEXEC);
		if (fd < 0 || fstat(fd, &st) || !S_ISREG(st.st_mode)) {
			fprintf(stderr, "web-desktop-agent: %s: %s\n", names[i], fd < 0 ? strerror(errno) : "not a file");
			rc = 1;
			continue;
		}
		char ctl[CMSG_SPACE(sizeof(int))] = { 0 }, ok = 'n';
		struct iovec v = { names[i], strlen(names[i]) };
		struct msghdr m = { .msg_iov = &v, .msg_iovlen = 1, .msg_control = ctl, .msg_controllen = sizeof ctl };
		struct cmsghdr *h = CMSG_FIRSTHDR(&m);
		h->cmsg_level = SOL_SOCKET, h->cmsg_type = SCM_RIGHTS, h->cmsg_len = CMSG_LEN(sizeof(int));
		memcpy(CMSG_DATA(h), &fd, sizeof fd);
		if (sendmsg(s, &m, 0) < 0 || recv(s, &ok, 1, 0) != 1 || ok != 'y') {
			fprintf(stderr, "web-desktop-agent: %s: the page did not take it\n", names[i]);
			rc = 1;
		}
		close(fd);
	}
	return rc;
}

static int settings(void)
{
	struct sockaddr_un a = local();
	int s = socket(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC, 0);
	char ok = 'n';
	if (connect(s, (void *)&a, sizeof a) || send(s, "settings", 8, 0) != 8 || recv(s, &ok, 1, 0) != 1 || ok != 'y')
		return fprintf(stderr, "web-desktop-agent: no page shows this desktop\n"), 1;
	return 0;
}

static int ready(const char *display)
{
	char path[64];
	struct sockaddr_un a = { .sun_family = AF_UNIX };
	if (display[0] != ':') return 64;
	snprintf(path, sizeof path, "/tmp/.X11-unix/X%d", atoi(display + 1));
	strcpy(a.sun_path, path);
	for (int i = 0; i < 3000; i++, usleep(20000)) {
		int s = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
		if (!connect(s, (void *)&a, sizeof a)) {
			struct x11 x;
			close(s);
			setenv("DISPLAY", display, 1);
			/* The first answer: the server has its screen now. */
			return x11_open(&x) ? 1 : 0;
		}
		close(s);
	}
	return fprintf(stderr, "web-desktop-agent: the X server does not answer\n"), 1;
}

int main(int argc, char **argv)
{
	if (argc == 2 && !strcmp(argv[1], "settings")) return settings();
	if (argc == 3 && !strcmp(argv[1], "ready")) return ready(argv[2]);
	if (argc > 2 && !strcmp(argv[1], "send")) return send_files(argc - 2, argv + 2);
	if (argc > 3 || (argc > 1 && strcmp(argv[1], "serve"))) return fprintf(stderr, "usage: web-desktop-agent [serve [HELPER] | send FILE... | settings | ready DISPLAY]\n"), 64;
	if (argc == 3) helper_path = argv[2];
	signal(SIGCHLD, SIG_IGN);
	x_start();
	struct sockaddr_vm vm = { .svm_family = AF_VSOCK, .svm_port = PORT, .svm_cid = VMADDR_CID_ANY };
	int v = socket(AF_VSOCK, SOCK_STREAM | SOCK_CLOEXEC, 0);
	if (v < 0 || bind(v, (void *)&vm, sizeof vm) || listen(v, 2)) return perror("web-desktop-agent: vsock"), 1;
	struct sockaddr_un a = local();
	unlink(a.sun_path);
	int u = socket(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC, 0);
	if (bind(u, (void *)&a, sizeof a) || listen(u, 4)) return perror("web-desktop-agent: socket"), 1;
	for (;;) {
		struct pollfd p[] = { { X.fd, POLLIN, 0 }, { v, POLLIN, 0 }, { u, POLLIN, 0 }, { page, POLLIN, 0 } };
		x_events();
		if (poll(p, 4, -1) < 0 && errno != EINTR) return perror("web-desktop-agent: poll"), 1;
		if (p[0].revents && x11_read(&X)) return 0; /* The session ended. */
		if (page >= 0 && p[3].revents) from_page();
		if (p[1].revents & POLLIN) {
			struct sockaddr_vm who;
			socklen_t n = sizeof who;
			int c = accept4(v, (void *)&who, &n, SOCK_CLOEXEC);
			if (c >= 0 && who.svm_cid != VMADDR_CID_HOST) close(c);
			else if (c >= 0) {
				const char *hi = helper_path ? VERSION " clipboard files settings size layout" : VERSION " clipboard files settings";
				drop_page();
				page = c;
				frame('h', 0, hi, strlen(hi));
			}
		}
		if (p[2].revents & POLLIN) from_program(u);
	}
}
