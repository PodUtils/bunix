/* SPDX-License-Identifier: 0BSD */
#define _GNU_SOURCE
/* The taskbar, the start menu and the desktop of bunix, in one process.
 *
 *   web-desktop-shell run [DIR]     DIR: the pictures and settings of the look
 *   web-desktop-shell settings [SUBJECT]   the window with the settings
 *   web-desktop-shell where         the start button of the running one: X Y W H
 */
#include "own.h"
#include "settings.h"
#include "tasks.h"
#include <X11/Xatom.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/inotify.h>
#include <sys/prctl.h>
#include <unistd.h>

/* SIGUSR1 opens and closes the start menu, SIGHUP takes new settings. */
static volatile sig_atomic_t asked;
static void on_signal(int s) { asked = s; }

/* The place is a property of the root window, so each program can ask for it. */
static void tell_place(void) {
	static Rect told;
	Rect r = bar_start();
	if (!memcmp(&r, &told, sizeof r)) return;
	told = r;
	long at[5] = { r.x, r.y, r.w, r.h, getpid() };
	XChangeProperty(dpy, root, XInternAtom(dpy, "_BUNIX_START", False), XA_CARDINAL, 32, PropModeReplace, (unsigned char *)at, 5);
}
static int where(int note) {
	unsigned long n = 0;
	long *at = x_open() ? NULL : x_prop(root, XInternAtom(dpy, note ? "_BUNIX_NOTE" : "_BUNIX_START", False), XA_CARDINAL, &n);
	if (!at || n < 4) return fprintf(stderr, "web-desktop-shell: no %s on this screen\n", note ? "note" : "taskbar"), 1;
	return printf("%ld %ld %ld %ld\n", at[0], at[1], at[2], at[3]) < 0;
}
static void new_size(const XConfigureEvent *e) {
	if (e->window != root || (e->width == sw && e->height == sh)) return;
	sw = e->width, sh = e->height;
	menu_close(), list_close(), sound_close();
	desk_size(), bar_size(), note_size();
	tell_place();
}
int main(int argc, char **argv) {
	/* After a new start in its place the kernel would call it "exe". */
	prctl(PR_SET_NAME, "web-desktop-shell");
	const char *dir = argc > 2 ? argv[2] : "/usr/share/bunix/look";
	if (argc > 1 && !strcmp(argv[1], "where")) return where(argc > 2 && !strcmp(argv[2], "note"));
	int settings = argc > 1 && !strcmp(argv[1], "settings");
	if (argc < 2 || (strcmp(argv[1], "run") && !settings)) return fputs("usage: web-desktop-shell run [DIRECTORY] | settings [SUBJECT] | where [note]\n", stderr), 64;
	if (settings) dir = getenv("BUNIX_LOOK") ? getenv("BUNIX_LOOK") : "/usr/share/bunix/look";
	/* Signals come only while we wait, so none is lost between the look at it and the wait. */
	sigset_t held, open;
	sigemptyset(&held), sigaddset(&held, SIGUSR1), sigaddset(&held, SIGHUP), sigprocmask(SIG_BLOCK, &held, &open);
	sigdelset(&open, SIGUSR1), sigdelset(&open, SIGHUP);
	signal(SIGCHLD, SIG_IGN), signal(SIGUSR1, on_signal), signal(SIGHUP, on_signal);
	if (x_open()) return fputs("web-desktop-shell: no screen with 24 bits\n", stderr), 1;
	int dpi = look.dpi = x_dpi();
	if (conf_load(dir)) return fprintf(stderr, "web-desktop-shell: no settings in %s\n", dir), 1;
	if (text_open(look.regular, look.bold)) return fprintf(stderr, "web-desktop-shell: no font %s\n", look.regular), 1;
	if (icons_open(look.pack) < 0) fprintf(stderr, "web-desktop-shell: no icons %s\n", look.pack);
	if (icons_open(look.programs) < 0) fprintf(stderr, "web-desktop-shell: no icons %s\n", look.programs);
	if (settings) return settings_run(argc > 2 ? argv[2] : "look");
	apps_open(look.apps);
	xsettings_open(dpi), own_apply(), sound_open();
	desk_open(), bar_open(), keys_open();
	tell_place();
	note_open();
	/* A folder of the PC comes or goes: its icon does too. */
	int pc = inotify_init1(IN_CLOEXEC | IN_NONBLOCK);
	if (pc >= 0) inotify_add_watch(pc, pc_place(), IN_CREATE | IN_DELETE | IN_MOVE | IN_ONLYDIR);
	for (;;) {
		/* New settings or another size of text: the program starts again in its place. */
		if (asked == SIGHUP) execv("/proc/self/exe", argv);
		if (asked) asked = 0, menu_toggle();
		while (XPending(dpy)) {
			XEvent e;
			XNextEvent(dpy, &e);
			/* Only the last place of the pointer matters. */
			while (e.type == MotionNotify && XCheckTypedWindowEvent(dpy, e.xany.window, MotionNotify, &e)) ;
			Win *w = win_of(e.xany.window);
			if ((e.xany.window == root && keys_event(&e)) || tray_event(&e)) continue;
			if (w) w->event(w, &e);
			else if (e.type == ConfigureNotify) new_size(&e.xconfigure), keys_moved(&e.xconfigure);
			else if (e.type == PropertyNotify && e.xproperty.window == root && e.xproperty.atom == atoms[A_WM_CHECK] && e.xproperty.state == PropertyNewValue) desk_lower(), bar_again();
			else if (e.type == PropertyNotify && e.xproperty.atom == XA_RESOURCE_MANAGER && x_dpi() != dpi) asked = SIGHUP;
			else if (e.type == PropertyNotify && tasks_changed(&e.xproperty)) bar_draw();
		}
		if (asked) continue;
		/* The dock grows with each program, and its start button moves. */
		tell_place();
		struct pollfd p[2] = { { ConnectionNumber(dpy), POLLIN, 0 }, { pc, POLLIN, 0 } };
		struct timespec t = { bar_minute(), 0 };
		keys_look();
		if (keys_moving()) t = (struct timespec){ 0, 100000000 };
		XFlush(dpy);
		if (ppoll(p, 2, &t, &open) <= 0) continue;
		if (p[0].revents & (POLLHUP | POLLERR)) return 0;
		if (p[1].revents) asked = SIGHUP;
	}
}
