/* SPDX-License-Identifier: 0BSD */
#include "tasks.h"
#include <X11/Xatom.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

Task tasks[MAX_TASKS];
int ntasks;
Window focused;
static Client clients[64];
static int nclients;

static void read_title(Client *c) {
	char *s = x_prop(c->id, atoms[A_NAME], atoms[A_UTF8], NULL);
	if (!s) s = x_prop(c->id, XA_WM_NAME, AnyPropertyType, NULL);
	snprintf(c->title, sizeof c->title, "%s", s ? s : "Window");
	if (s) XFree(s);
}
static int read_state(Client *c) {
	unsigned long n = 0;
	int skip = 0;
	Atom *a = x_prop(c->id, atoms[A_STATE], XA_ATOM, &n);
	c->hidden = c->urgent = c->maxed = 0;
	for (unsigned long i = 0; a && i < n; i++) {
		if (a[i] == atoms[A_HIDDEN]) c->hidden = 1;
		if (a[i] == atoms[A_ATTENTION]) c->urgent = 1;
		if (a[i] == atoms[A_MAXED]) c->maxed = 1;
		if (a[i] == atoms[A_SKIP]) skip = 1;
	}
	if (a) XFree(a);
	return skip;
}
static int read_client(Client *c, Window id) {
	unsigned long n = 0;
	XClassHint h = { 0 };
	memset(c, 0, sizeof *c);
	c->id = id;
	Atom *t = x_prop(id, atoms[A_TYPE], XA_ATOM, &n);
	int skip = t && (t[0] == atoms[A_DOCK] || t[0] == atoms[A_DESKTOP]);
	if (t) XFree(t);
	if (read_state(c) || skip) return 0;
	read_title(c);
	if (XGetClassHint(dpy, id, &h)) {
		snprintf(c->cls, sizeof c->cls, "%s", h.res_class ? h.res_class : "");
		snprintf(c->name, sizeof c->name, "%s", h.res_name ? h.res_name : "");
		XFree(h.res_class), XFree(h.res_name);
	}
	XSelectInput(dpy, id, PropertyChangeMask | StructureNotifyMask);
	return 1;
}
/* The task for a window. With names in the bar each window has a task of its own,
 * after the others of its program; without names one task holds them all. */
static Task *task_for(int app, const Client *c) {
	int after = ntasks;
	for (int i = 0; i < ntasks; i++) {
		int same = app >= 0 ? tasks[i].app == app : tasks[i].app < 0 && tasks[i].n && !strcmp(tasks[i].win[0]->cls, c->cls);
		if (same && (!look.labels || !tasks[i].n)) return &tasks[i];
		if (same) after = i + 1;
	}
	if (ntasks == MAX_TASKS) return NULL;
	memmove(&tasks[after + 1], &tasks[after], (ntasks++ - after) * sizeof *tasks);
	tasks[after] = (Task){ .app = app };
	return &tasks[after];
}
static void group(void) {
	char pins[sizeof look.pinned], *p = pins, *id;
	ntasks = 0;
	snprintf(pins, sizeof pins, "%s", look.pinned);
	while ((id = strsep(&p, " "))) {
		int app = *id ? app_find(id) : -1;
		Task *t = app >= 0 ? task_for(app, NULL) : NULL;
		if (t) t->pinned = 1;
	}
	for (int i = 0; i < nclients; i++) {
		Task *t = task_for(app_of_class(clients[i].cls, clients[i].name), &clients[i]);
		if (!t || t->n == PER_TASK) continue;
		t->win[t->n++] = &clients[i];
		t->active |= clients[i].id == focused;
		t->urgent |= clients[i].urgent;
	}
}
static void read_focus(void) {
	Window *w = x_prop(root, atoms[A_ACTIVE], XA_WINDOW, NULL);
	focused = w ? *w : None;
	if (w) XFree(w);
}
void tasks_read(void) {
	unsigned long n = 0;
	Window *list = x_prop(root, atoms[A_CLIENT_LIST], XA_WINDOW, &n);
	nclients = 0;
	for (unsigned long i = 0; list && i < n && nclients < 64; i++) nclients += read_client(&clients[nclients], list[i]);
	if (list) XFree(list);
	read_focus();
	group();
}
int tasks_changed(XPropertyEvent *e) {
	if (e->window == root) {
		if (e->atom == atoms[A_CLIENT_LIST]) return tasks_read(), 1;
		if (e->atom != atoms[A_ACTIVE]) return 0;
		Window old = focused;
		read_focus();
		return old != focused && (group(), 1);
	}
	for (int i = 0; i < nclients; i++) {
		if (clients[i].id != e->window) continue;
		if (e->atom == atoms[A_NAME] || e->atom == XA_WM_NAME) return read_title(&clients[i]), look.labels;
		if (e->atom != atoms[A_STATE]) return 0;
		Client old = clients[i];
		read_state(&clients[i]);
		return (old.hidden != clients[i].hidden || old.urgent != clients[i].urgent || old.maxed != clients[i].maxed) && (group(), 1);
	}
	return 0;
}
const char *task_name(const Task *t) { return t->app >= 0 ? apps[t->app].name : t->win[0]->title; }

/* The place in _NET_WM_ICON of the picture that fits `size` best, or 0. */
static unsigned long best_icon(const unsigned long *p, unsigned long n, unsigned long size) {
	unsigned long best = 0;
	for (unsigned long i = 0; p && i + 2 < n && p[i] && p[i + 1] && p[i] <= 1024 && p[i + 1] <= 1024; i += 2 + p[i] * p[i + 1]) {
		if (i + 2 + p[i] * p[i + 1] > n) break;
		unsigned long old = best ? p[best - 2] : 0;
		if (!best || (old < size ? p[i] > old : p[i] >= size && p[i] < old)) best = i + 2;
	}
	return best;
}
/* The mean of all pixels that fall into one, premultiplied. */
static u32 *shrink(const unsigned long *p, int w, int h, int size) {
	u32 *px = calloc(size * size, 4);
	for (int i = 0; px && i < size * size; i++) {
		int x0 = i % size * w / size, x1 = (i % size + 1) * w / size, y0 = i / size * h / size, y1 = (i / size + 1) * h / size;
		unsigned a = 0, r = 0, g = 0, b = 0, m = 0;
		if (x1 <= x0) x1 = x0 + 1;
		if (y1 <= y0) y1 = y0 + 1;
		for (int y = y0; y < y1; y++)
			for (int x = x0; x < x1; x++, m++) {
				u32 v = p[y * w + x], va = v >> 24;
				a += va, r += (v >> 16 & 255) * va / 255, g += (v >> 8 & 255) * va / 255, b += (v & 255) * va / 255;
			}
		px[i] = a / m << 24 | r / m << 16 | g / m << 8 | b / m;
	}
	return px;
}
/* A program that is not in the index brings its own picture. It is made
 * smaller once, and kept while there are not eight newer ones. */
Icon task_icon(const Task *t, int size) {
	static struct { Window id; int size; u32 *px; } kept[8];
	static int next;
	unsigned long n = 0;
	if (t->app >= 0) return icon_get(apps[t->app].icon, size);
	for (int i = 0; i < 8; i++) if (kept[i].id == t->win[0]->id && kept[i].size == size) return (Icon){ kept[i].px, size, size };
	unsigned long *p = x_prop(t->win[0]->id, atoms[A_ICON], XA_CARDINAL, &n), at = best_icon(p, n, size);
	u32 *px = at ? shrink(p + at, p[at - 2], p[at - 1], size) : NULL;
	if (p) XFree(p);
	if (!px) return icon_get("program", size);
	free(kept[next].px);
	kept[next].id = t->win[0]->id, kept[next].size = size, kept[next].px = px;
	next = (next + 1) % 8;
	return (Icon){ px, size, size };
}
void window_show(Window w) { x_tell(w, atoms[A_ACTIVE], 2, CurrentTime, 0); }
void window_minimise(Window w) { x_tell(w, atoms[A_CHANGE], IconicState, 0, 0); }
void window_close(Window w) { x_tell(w, atoms[A_CLOSE], CurrentTime, 2, 0); }
int tasks_covered(void) {
	for (int i = 0; i < nclients; i++) if (clients[i].maxed && !clients[i].hidden) return 1;
	return 0;
}
int tasks_is_maxed(Window w) {
	for (int i = 0; i < nclients; i++) if (clients[i].id == w) return clients[i].maxed;
	return 0;
}
