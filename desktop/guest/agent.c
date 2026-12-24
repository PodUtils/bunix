/* SPDX-License-Identifier: 0BSD */
/* The desktop agent of the web machine: it joins the X session with the page
 * that shows it. The page connects to it over vsock, and connects again after
 * each restore of a snapshot.
 *
 *   web-desktop-agent [serve [HELPER]]  serve the page, until X ends
 *   web-desktop-agent send FILE...      give files to the page, which offers
 *                                       them to the user as downloads
 *   web-desktop-agent settings          the page shows its settings
 *   web-desktop-agent window [ID]       the page shows a window of the desktop,
 *                                       or the active one, in a browser window
 *                                       of its own
 *   web-desktop-agent windows           print a menu for that, for IceWM
 *   web-desktop-agent volume [0..100]   print the volume of the sound, or set
 *                                       it; the page makes it louder or not
 *   web-desktop-agent ready DISPLAY     wait until the X server answers, at
 *                                       most 60 seconds
 *   web-desktop-agent hid               web-desktop-hid.service: the devices
 *                                       for touch and pen
 *
 * It needs DISPLAY, HOME and XDG_RUNTIME_DIR, and no init system, no D-Bus
 * and no other program of a distribution. It does: the clipboard (text, both
 * ways), files into ~/Downloads and out, touch and pen, and displays for
 * programs with a browser window of their own (windows.c). With a HELPER it runs that
 * program for a new size of the screen ("size W H DPI"), a keyboard layout
 * ("layout NAME VARIANT") and a change of the display ("hotplug").
 * src/agent.ts has the frames, and test/agent.ts tests both sides together.
 * Exit codes: 0 done, 1 a fault, 64 usage. */
#define _GNU_SOURCE
#include "agent.h"
#include "displays.h"

#include <errno.h>
#include <linux/vm_sockets.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

#define PORT 1030

static struct x11 X;
static const char *helper_path;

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

/* "WORD WORD WORD" as arguments of the helper. */
static void words(const char *verb, const uint8_t *d, size_t n)
{
	char s[128], *v[6] = { NULL, (char *)verb };
	int c = 2;
	if (n >= sizeof s) return;
	memcpy(s, d, n);
	s[n] = 0;
	for (char *w = strtok(s, " "); w && c < 5; w = strtok(NULL, " ")) v[c++] = w;
	v[c] = NULL;
	helper(v);
}

/* X has taken the input until now: it answers us, then its thread for the
 * input gets the CPU, and it answers again. Then the window manager. */
static void sync_input(uint32_t id, enum client client)
{
	x11_atom(&X, "CLIPBOARD");
	usleep(2000);
	x11_atom(&X, "CLIPBOARD");
	if (!wm_ask(id, client)) {
		if (client) paste_wait(id, client == AFTER_CLICK);
		else frame('y', id, NULL, 0);
	}
}

void order(char type, uint32_t id, const uint8_t *d, size_t n)
{
	switch (type) {
	case 'C': clip_own(id, d, n); break;
	case 'S': words("size", d, n); break;
	case 'K': words("layout", d, n); break;
	case 'F': file_begin(id, d, n); break;
	case 'D': file_data(id, d, n); break;
	case 'E': file_end(id); break;
	case 'I': fingers_order(d, n); break;
	case 'W': windows_order(d, n); break;
	case 'T': file_answer(id, 1); break;
	case 'N': file_answer(id, 0); break;
	case 'Y':
		if (n && d[0] == 'E') {
			paste_escape(d + 1, n - 1);
			break;
		}
		if (n == 3 && d[0] == 'P' && pointer_wait(id, d[1], d[2])) break;
		sync_input(id, !n || d[0] != 'P' ? NO_CLIENT : n == 3 ? AFTER_CLICK : AFTER_PASTE);
		break;
	}
}

static void x_events(void)
{
	uint8_t e[32];
	uint32_t id;
	while (x11_event(&X, e)) {
		if (pointer_event(e, &id)) sync_input(id, AFTER_CLICK);
		else if (!clip_event(e) && X.randr_event && (e[0] & 0x7f) == X.randr_event + 1 && display_first(g32(e + 16))) helper((char *[]){ NULL, "hotplug", NULL });
	}
}

static int serve(void)
{
	uint8_t randr;
	signal(SIGCHLD, SIG_IGN);
	if (x11_open(&X)) return 1;
	clip_start(&X);
	paste_start(&X);
	pointer_start(&X);
	X.randr_event = x11_extension(&X, "RANDR", &randr);
	if (X.randr_event) {
		uint8_t s[12] = { randr, 4 };
		p32(s + 4, X.root), p16(s + 8, 4 /* OutputChange */);
		x11_send(&X, s, 12);
	}
	struct sockaddr_vm vm = { .svm_family = AF_VSOCK, .svm_port = PORT, .svm_cid = VMADDR_CID_ANY };
	int v = socket(AF_VSOCK, SOCK_STREAM | SOCK_CLOEXEC, 0), u = local_listen(), displays = windows_start();
	if (v < 0 || bind(v, (void *)&vm, sizeof vm) || listen(v, 2)) return perror("web-desktop-agent: vsock"), 1;
	if (u < 0) return perror("web-desktop-agent: socket"), 1;
	/* ms until a program that waits gets the place of one that says nothing. */
	int seat = 0;
	for (;;) {
		/* A file goes on when the page has taken most of the last part. */
		int more = file_active() && page_waiting() < 65536;
		struct pollfd p[] = {
			{ X.fd, POLLIN, 0 }, { v, POLLIN, 0 }, { page, POLLIN | (page_waiting() ? POLLOUT : 0), 0 },
			{ file_active() || file_waits() || seat ? -1 : u, POLLIN, 0 }, { file_active() || file_waits() ? -1 : local_client(), POLLIN, 0 },
			{ fingers_fd(), POLLIN, 0 }, { windows_fd(), POLLIN, 0 },
		};
		x_events();
		windows_events();
		if (poll(p, 7, more ? 0 : seat ? seat : page_waiting() ? 5000 : -1) < 0) {
			if (errno == EINTR) continue;
			return perror("web-desktop-agent: poll"), 1;
		}
		if (p[0].revents && x11_read(&X)) return 0; /* The session ended. */
		if (p[5].revents) fingers_read();
		if (p[6].revents) windows_read();
		if (page_stuck()) page_drop();
		if (page >= 0 && p[2].revents & POLLOUT) page_write();
		if (page >= 0 && p[2].revents & (POLLIN | POLLHUP | POLLERR)) page_read();
		if (p[1].revents & POLLIN) {
			struct sockaddr_vm who;
			socklen_t n = sizeof who;
			int c = accept4(v, (void *)&who, &n, SOCK_CLOEXEC);
			if (c >= 0 && who.svm_cid != VMADDR_CID_HOST) close(c);
			else if (c >= 0) {
				char hi[96];
				/* "small": Firefox runs without a process for each web site (web-desktop start). */
				snprintf(hi, sizeof hi, "%s clipboard files settings sync%s%s%s%s%s", VERSION, helper_path ? " size layout" : "", clip_holds() ? " holds" : "", getenv("MOZ_FORCE_DISABLE_FISSION") ? " small" : "", fingers_can() ? " hid" : "", displays ? " displays" : "");
				page_set(c);
				frame('h', 0, hi, strlen(hi));
				fingers_tell();
				volume_send();
			}
		}
		if (p[4].revents) local_read();
		seat = p[3].revents & POLLIN ? local_accept(u) : 0;
		if (more && file_active()) file_more();
	}
}

static int ready(const char *display)
{
	struct sockaddr_un a = { .sun_family = AF_UNIX };
	if (display[0] != ':') return 64;
	snprintf(a.sun_path, sizeof a.sun_path, "/tmp/.X11-unix/X%d", atoi(display + 1));
	for (int i = 0; i < 3000; i++, usleep(20000)) {
		int s = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0), no = connect(s, (void *)&a, sizeof a);
		close(s);
		if (no) continue;
		setenv("DISPLAY", display, 1);
		/* The first answer: the server has its screen now. */
		return x11_open(&X) ? 1 : 0;
	}
	return fprintf(stderr, "web-desktop-agent: the X server does not answer\n"), 1;
}

int main(int argc, char **argv)
{
	const char *verb = argc > 1 ? argv[1] : "serve";
	if (argc > 2 && !strcmp(verb, "send")) return client(argc - 1, argv + 1);
	if (argc == 2 && !strcmp(verb, "settings")) return client(1, argv + 1);
	if ((argc == 2 || argc == 3) && !strcmp(verb, "volume")) return client(argc - 1, argv + 1);
	if ((argc == 2 || argc == 3) && !strcmp(verb, "window")) return client(argc - 1, argv + 1);
	if (argc == 2 && !strcmp(verb, "windows")) return windows_menu();
	if (argc == 3 && !strcmp(verb, "ready")) return ready(argv[2]);
	if (argc == 2 && !strcmp(verb, "hid")) return hid_serve();
	if (argc > 3 || strcmp(verb, "serve")) return fprintf(stderr, "usage: web-desktop-agent [serve [HELPER] | send FILE... | settings | window [ID] | windows | volume [N] | ready DISPLAY | hid]\n"), 64;
	if (argc == 3) helper_path = argv[2];
	return serve();
}
