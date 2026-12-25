/* SPDX-License-Identifier: 0BSD */
#include "own.h"
#include "look.h"
#include <X11/Xatom.h>
#include <errno.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

static struct { char name[32], value[1024]; } lines[64];
static int nlines;

/* A file in the home of the user; the directories are made. */
static const char *home_file(const char *name) {
	static char path[600];
	const char *home = getenv("HOME");
	snprintf(path, sizeof path, "%s/%s", home ? home : "/tmp", name);
	for (char *p = strchr(path + strlen(home ? home : "/tmp") + 1, '/'); p; p = strchr(p + 1, '/')) *p = 0, mkdir(path, 0755), *p = '/';
	return path;
}
/* A new file in one step: a reader sees the old one or the new one. */
static int write_file(const char *path, const char *text, size_t n) {
	char part[640];
	snprintf(part, sizeof part, "%s.new", path);
	FILE *f = fopen(part, "we");
	if (!f) return -1;
	int bad = fwrite(text, 1, n, f) != n;
	bad |= fclose(f) != 0;
	return bad || rename(part, path) ? unlink(part), -1 : 0;
}
static size_t read_file(const char *path, char *to, size_t max) {
	FILE *f = fopen(path, "re");
	size_t n = f ? fread(to, 1, max - 1, f) : 0;
	if (f) fclose(f);
	to[n] = 0;
	return n;
}
int own_load(void) {
	static char all[65536];
	char *p = all, *line;
	read_file(home_file(".config/bunix/look.conf"), all, sizeof all);
	for (nlines = 0; (line = strsep(&p, "\n")) && nlines < 64;)
		nlines += sscanf(line, "%31s %1023[^\n]", lines[nlines].name, lines[nlines].value) == 2 && *line != '#';
	return nlines;
}
const char *own_get(const char *name, const char *otherwise) {
	for (int i = 0; i < nlines; i++) if (!strcmp(lines[i].name, name)) return lines[i].value;
	return otherwise;
}
int own_set(const char *name, const char *value) {
	static char all[70000];
	size_t n = 0;
	int i = 0;
	while (i < nlines && strcmp(lines[i].name, name)) i++;
	if (i == 64) return errno = ENOSPC, -1;
	if (i == nlines) nlines++;
	snprintf(lines[i].name, sizeof lines[i].name, "%s", name), snprintf(lines[i].value, sizeof lines[i].value, "%s", value);
	for (i = 0; i < nlines; i++) n += sprintf(all + n, "%s %s\n", lines[i].name, lines[i].value);
	return write_file(home_file(".config/bunix/look.conf"), all, n);
}
/* The file gets this text, if it has another one. Returns 1 if it had. */
static int renew(const char *name, const char *text, size_t n) {
	static char now[16384];
	const char *path = home_file(name);
	if (read_file(path, now, sizeof now) == n && !memcmp(now, text, n)) return 0;
	return write_file(path, text, n) == 0;
}
static pid_t pid_of(Window w) {
	long *p = x_prop(w, XInternAtom(dpy, "_NET_WM_PID", False), XA_CARDINAL, NULL);
	pid_t pid = p ? *p : 0;
	if (p) XFree(p);
	return pid;
}
void own_apply(void) {
	static char text[16384];
	const char *mode = look.dark ? "dark" : "light", *system = "/etc/X11/icewm/theme";
	char want[96], now[96], from[300];
	int n = snprintf(want, sizeof want, "Theme=\"bunix-%s%s-%d/default.theme\"\n", mode, look.round ? "-round" : "", look.dpi);
	/* The user's file only when the one of the system is not right. */
	int own = access(home_file(".config/icewm/theme"), F_OK) == 0;
	read_file(system, now, sizeof now);
	if ((own || strcmp(now, want)) && renew(".config/icewm/theme", want, n)) {
		Window *check = x_prop(root, XInternAtom(dpy, "_NET_SUPPORTING_WM_CHECK", False), XA_WINDOW, NULL);
		pid_t pid = check ? pid_of(*check) : 0;
		if (check) XFree(check);
		if (pid > 1) kill(pid, SIGHUP);
	}
	/* New terminals; a terminal that is open keeps its colours. */
	snprintf(from, sizeof from, "%s/%s/lxterminal.conf", look.dir, mode);
	size_t size = read_file(from, text, sizeof text);
	if (size) renew(".config/lxterminal/lxterminal.conf", text, size);
	/* The terminal listens for its edge only to the file of the user. We never change one that is there. */
	const char *css = "/* A little space at the edge of the terminal. */\nvte-terminal { padding: 6px 10px; }\n";
	if (access(home_file(".config/gtk-3.0/gtk.css"), F_OK)) write_file(home_file(".config/gtk-3.0/gtk.css"), css, strlen(css));
	/* For programs that start without the settings of the screen. */
	n = snprintf(text, sizeof text, "[Settings]\ngtk-theme-name=bunix-%s\ngtk-icon-theme-name=bunix-%s\ngtk-font-name=Atkinson Hyperlegible Next 10.5\ngtk-enable-animations=0\ngtk-overlay-scrolling=0\n", mode, mode);
	renew(".config/gtk-3.0/settings.ini", text, n);
}
void own_tell(void) {
	unsigned long n = 0;
	long *at = x_prop(root, XInternAtom(dpy, "_BUNIX_START", False), XA_CARDINAL, &n);
	if (at && n == 5 && at[4] > 1) kill(at[4], SIGHUP);
	if (at) XFree(at);
}
