/* SPDX-License-Identifier: 0BSD */
/* What a window is, for the page: its size, its program, its title, its
 * picture. windows.c lists the frames. */
#include "agent.h"
#include "windows.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* The largest side of a picture. */
#define ICON 256

size_t get(uint32_t id, uint32_t atom, uint32_t type, uint32_t from, uint32_t longs, uint8_t **r)
{
	uint8_t q[24] = { 20 };
	p32(q + 4, id), p32(q + 8, atom), p32(q + 12, type), p32(q + 16, from), p32(q + 20, longs);
	x11_send(&windows_x, q, 24);
	*r = NULL;
	if (!x11_reply(&windows_x, r)) return 0;
	size_t n = (size_t)g32(*r + 16) * ((*r)[1] / 8);
	if (n) return n;
	free(*r);
	*r = NULL;
	return 0;
}

uint32_t get32(uint32_t id, uint32_t atom, uint32_t type)
{
	uint8_t *r;
	uint32_t v = get(id, atom, type, 0, 1, &r) >= 4 ? g32(r + 32) : 0;
	free(r);
	return v;
}

/* The last part of the control group: "run-r12.service". */
static void unit_of(uint32_t pid, char out[80])
{
	char path[40], line[512];
	strcpy(out, "-");
	snprintf(path, sizeof path, "/proc/%u/cgroup", pid);
	FILE *f = pid ? fopen(path, "r") : NULL;
	if (!f) return;
	if (fgets(line, sizeof line, f)) {
		char *s = strrchr(line, '/');
		line[strcspn(line, "\n")] = 0;
		if (s && s[1] && strlen(s + 1) < 80 && !strpbrk(s + 1, " \t")) strcpy(out, s + 1);
	}
	fclose(f);
}

static size_t put_utf8(char *out, const uint8_t *s, size_t n, int latin)
{
	size_t k = 0;
	for (size_t i = 0; i < n && k < 510; i++) {
		if (s[i] < 32 || s[i] == 127) continue;
		if (latin && s[i] > 127) out[k++] = 0xc0 | s[i] >> 6, out[k++] = 0x80 | (s[i] & 63);
		else out[k++] = s[i];
	}
	return k;
}

void say_window(struct win *w)
{
	char s[1400], unit[80];
	uint8_t *r;
	size_t n;
	unit_of(w->pid, unit);
	int k = snprintf(s, sizeof s, "window %u %u %d %u %u %s%s%s %u %s ", w->id, w->parent, home(w), w->w, w->h,
		w->dialog ? "d" : "", w->full ? "f" : "", w->dialog || w->full ? "" : "-", w->pid, unit);
	for (int i = 0; i < 8; i++) k += sprintf(s + k, "%02x", w->mark[i]);
	s[k++] = '\n';
	n = get(w->id, WM_CLASS, STRING, 0, 64, &r);
	/* The name of the program and that of its kind, with a 0 behind each. */
	const uint8_t *kind = n ? memchr(r + 32, 0, n) : NULL;
	if (kind) k += put_utf8(s + k, kind + 1, strnlen((const char *)kind + 1, n - (kind + 1 - (r + 32))), 1);
	free(r);
	s[k++] = '\n';
	n = get(w->id, A.name, A.utf8, 0, 128, &r);
	if (r) k += put_utf8(s + k, r + 32, n, 0);
	else if ((n = get(w->id, WM_NAME, 0, 0, 128, &r))) k += put_utf8(s + k, r + 32, n, g32(r + 8) == STRING);
	free(r);
	uint32_t hash = 2166136261u;
	for (int i = 0; i < k; i++) hash = (hash ^ (uint8_t)s[i]) * 16777619u;
	if (hash == w->said) return;
	w->said = hash;
	frame('w', 0, s, k);
}

/* The largest picture that is not over ICON. */
void say_icon(struct win *w)
{
	uint32_t at = 0, best = 0, bw = 0, bh = 0;
	uint8_t *r;
	w->told_icon = 1;
	for (int i = 0; i < 16; i++) {
		if (get(w->id, A.icon, CARDINAL, at, 2, &r) < 8) { free(r); break; }
		uint32_t iw = g32(r + 32), ih = g32(r + 36);
		free(r);
		if (!iw || !ih || iw > 1024 || ih > 1024) break;
		if (iw <= ICON && ih <= ICON && iw * ih > bw * bh) best = at + 2, bw = iw, bh = ih;
		at += 2 + iw * ih;
	}
	if (!bw || get(w->id, A.icon, CARDINAL, best, bw * bh, &r) != (size_t)bw * bh * 4) return;
	char *m = must(malloc(64 + bw * bh * 4));
	int k = snprintf(m, 64, "icon %u %u %u\n", w->id, bw, bh);
	memcpy(m + k, r + 32, bw * bh * 4);
	frame('w', 0, m, k + bw * bh * 4);
	free(m);
	free(r);
}

/* The menu of the desktop: a line for each window, as IceWM reads a menu. */
int windows_menu(void)
{
	uint8_t *all, *r;
	if (x11_open(&windows_x)) return 1;
	uint32_t name = x11_atom(&windows_x, "_NET_WM_NAME"), utf8 = x11_atom(&windows_x, "UTF8_STRING"), type = x11_atom(&windows_x, "_NET_WM_WINDOW_TYPE"), dock = x11_atom(&windows_x, "_NET_WM_WINDOW_TYPE_DOCK");
	size_t n = get(windows_x.root, x11_atom(&windows_x, "_NET_CLIENT_LIST"), WINDOW, 0, 128, &all);
	for (size_t i = 0; i + 4 <= n; i += 4) {
		uint32_t id = g32(all + 32 + i);
		char title[520];
		if (get32(id, WM_TRANSIENT_FOR, WINDOW) || get32(id, type, ATOM) == dock) continue;
		size_t k = get(id, name, utf8, 0, 40, &r);
		int latin = !r;
		if (latin) k = get(id, WM_NAME, 0, 0, 40, &r);
		k = r ? put_utf8(title, r + 32, k, latin) : 0;
		free(r);
		title[k] = 0;
		/* The title is a word in quotes there. */
		for (char *c = title; *c; c++) if (*c == '"' || *c == '\\') *c = '\'';
		printf("prog \"%s\" - /usr/lib/podos/web-desktop-agent window %u\n", *title ? title : "?", id);
	}
	free(all);
	return 0;
}
