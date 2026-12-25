/* SPDX-License-Identifier: 0BSD */
#include "look.h"
#include <X11/Xatom.h>
#include <stdlib.h>
#include <time.h>
#include <unistd.h>
#include <string.h>

Display *dpy;
Window root;
int sw, sh;
Atom atoms[ATOMS];
static Win *wins[24];
static GC gc;
static int depth;
static Visual *visual;

/* A window can be gone before we ask for it: that is no reason to end. */
static int on_error(Display *d, XErrorEvent *e) { (void)d, (void)e; return 0; }

int x_open(void) {
	static char *names[] = { "_NET_CLIENT_LIST", "_NET_ACTIVE_WINDOW", "_NET_WM_NAME", "_NET_WM_VISIBLE_NAME", "UTF8_STRING", "_NET_WM_STATE",
		"_NET_WM_STATE_HIDDEN", "_NET_WM_STATE_SKIP_TASKBAR", "_NET_WM_WINDOW_TYPE", "_NET_WM_WINDOW_TYPE_DOCK", "_NET_WM_WINDOW_TYPE_DESKTOP",
		"_NET_WM_STRUT_PARTIAL", "_NET_CLOSE_WINDOW", "_NET_SHOWING_DESKTOP", "_NET_WM_ICON", "WM_STATE", "WM_CHANGE_STATE",
		"_NET_WM_STATE_DEMANDS_ATTENTION", "WM_CLASS", "_NET_WM_WINDOW_TYPE_DIALOG",
		"_NET_WM_STATE_MAXIMIZED_VERT", "_NET_WM_STATE_MAXIMIZED_HORZ", "_NET_FRAME_EXTENTS", "_NET_MOVERESIZE_WINDOW", "_NET_SUPPORTING_WM_CHECK" };
	_Static_assert(sizeof names / sizeof *names == ATOMS, "each atom has a name");
	if (!(dpy = XOpenDisplay(NULL))) return -1;
	XSetErrorHandler(on_error);
	int s = DefaultScreen(dpy);
	root = RootWindow(dpy, s), sw = DisplayWidth(dpy, s), sh = DisplayHeight(dpy, s);
	visual = DefaultVisual(dpy, s), depth = DefaultDepth(dpy, s);
	XInternAtoms(dpy, names, ATOMS, False, atoms);
	gc = XCreateGC(dpy, root, 0, NULL);
	XSelectInput(dpy, root, PropertyChangeMask | StructureNotifyMask);
	return depth == 24 ? 0 : -1;
}
Win *win_new(int x, int y, int w, int h, int above, void (*event)(Win *, XEvent *)) {
	Win *n = calloc(1, sizeof *n);
	size_t i = 0;
	if (!n) abort();
	XSetWindowAttributes a = { .background_pixmap = None, .override_redirect = above, .bit_gravity = NorthWestGravity,
		.event_mask = ExposureMask | ButtonPressMask | ButtonReleaseMask | PointerMotionMask | LeaveWindowMask | EnterWindowMask | KeyPressMask };
	n->event = event;
	n->x = x, n->y = y, n->w = w, n->h = h;
	n->id = XCreateWindow(dpy, root, x, y, w, h, 0, depth, InputOutput, visual, CWBackPixmap | CWOverrideRedirect | CWBitGravity | CWEventMask, &a);
	while (i < sizeof wins / sizeof *wins - 1 && wins[i]) i++;
	wins[i] = n;
	return n;
}
Win *win_of(Window id) {
	for (size_t i = 0; i < sizeof wins / sizeof *wins; i++) if (wins[i] && wins[i]->id == id) return wins[i];
	return NULL;
}
void win_place(Win *w, int x, int y, int wd, int h) {
	if (w->c.px && (wd != w->w || h != w->h)) free(w->c.px), w->c.px = NULL;
	w->x = x, w->y = y, w->w = wd, w->h = h;
	XMoveResizeWindow(dpy, w->id, x, y, wd, h);
}
/* Memory for the picture of a window: only while it is shown. */
static void picture(Win *w) {
	if (w->c.px) return;
	w->c = (Canvas){ calloc(w->w * w->h, 4), w->w, w->h };
	if (!w->c.px) abort();
}
void win_show(Win *w) {
	picture(w);
	w->shown = 1;
	XMapRaised(dpy, w->id);
}
void win_hide(Win *w) {
	if (!w->shown) return;
	XUnmapWindow(dpy, w->id);
	free(w->c.px);
	w->c.px = NULL, w->shown = 0;
}
/* The part r of a picture, to (x, y) of the window. */
void x_put(Window id, const Canvas *c, Rect r, int x, int y) {
	if (r.x < 0) r.w += r.x, x -= r.x, r.x = 0;
	if (r.y < 0) r.h += r.y, y -= r.y, r.y = 0;
	if (r.x + r.w > c->w) r.w = c->w - r.x;
	if (r.y + r.h > c->h) r.h = c->h - r.y;
	if (!c->px || r.w <= 0 || r.h <= 0) return;
	XImage im = { .width = c->w, .height = c->h, .format = ZPixmap, .data = (char *)c->px, .byte_order = LSBFirst, .bitmap_unit = 32,
		.bitmap_bit_order = LSBFirst, .bitmap_pad = 32, .depth = depth, .bytes_per_line = c->w * 4, .bits_per_pixel = 32,
		.red_mask = 0xff0000, .green_mask = 0xff00, .blue_mask = 0xff };
	XInitImage(&im);
	XPutImage(dpy, id, gc, &im, r.x, r.y, x, y, r.w, r.h);
}
void win_put(Win *w, Rect r) { x_put(w->id, &w->c, r, r.x, r.y); }
/* The screen below a window that opens: its soft edge is mixed with it. */
void win_below(Win *w) {
	picture(w);
	int x = w->x < 0 ? 0 : w->x, y = w->y < 0 ? 0 : w->y, r = w->x + w->w > sw ? sw : w->x + w->w, b = w->y + w->h > sh ? sh : w->y + w->h;
	XImage *im = r > x && b > y ? XGetImage(dpy, root, x, y, r - x, b - y, AllPlanes, ZPixmap) : NULL;
	if (!im) return;
	for (int j = 0; j < im->height; j++)
		memcpy(w->c.px + (j + y - w->y) * w->w + (x - w->x), im->data + j * im->bytes_per_line, im->width * 4);
	XDestroyImage(im);
}
/* Popups hold the pointer: a click outside closes them. */
int x_grab(Win *w) {
	int pointer = 0, keys = 0;
	XSync(dpy, False);
	/* The window manager can hold them for a moment, and the window must be on the screen. */
	for (int i = 0; i < 40 && !(pointer && keys); i++) {
		if (!pointer) pointer = XGrabPointer(dpy, w->id, True, ButtonPressMask | ButtonReleaseMask | PointerMotionMask, GrabModeAsync, GrabModeAsync, None, None, CurrentTime) == GrabSuccess;
		if (!keys) keys = XGrabKeyboard(dpy, w->id, True, GrabModeAsync, GrabModeAsync, CurrentTime) == GrabSuccess;
		if (!(pointer && keys)) nanosleep(&(struct timespec){ 0, 5000000 }, NULL);
	}
	return pointer && keys ? 0 : -1;
}
void x_ungrab(void) { XUngrabPointer(dpy, CurrentTime), XUngrabKeyboard(dpy, CurrentTime); }

/* A property of a window, or NULL. The caller frees it with XFree. */
void *x_prop(Window w, Atom name, Atom type, unsigned long *n) {
	Atom t;
	int f;
	unsigned long left, count = 0;
	unsigned char *p = NULL;
	if (XGetWindowProperty(dpy, w, name, 0, 1 << 18, False, type, &t, &f, &count, &left, &p) != Success) return NULL;
	if (n) *n = count;
	if (p && !count) XFree(p), p = NULL;
	return p;
}
void x_tell(Window w, Atom what, long a, long b, long c) {
	XEvent e = { .xclient = { .type = ClientMessage, .window = w, .message_type = what, .format = 32, .data.l = { a, b, c } } };
	XSendEvent(dpy, root, False, SubstructureNotifyMask | SubstructureRedirectMask, &e);
}
/* The size of text that the page asks for: Xft.dpi of the X resources. */
int x_dpi(void) {
	char *all = x_prop(root, XA_RESOURCE_MANAGER, XA_STRING, NULL), *at = all ? strstr(all, "Xft.dpi:") : NULL;
	int dpi = at ? atoi(at + 8) : 96;
	if (all) XFree(all);
	return dpi;
}
/* The picture of a window for the window manager, in three sizes. */
void win_icon(Win *w, const char *name) {
	static const int sizes[] = { 16, 32, 48 };
	long *all = NULL;
	size_t n = 0;
	for (int i = 0; i < 3; i++) {
		Icon ic = icon_get(name, S(sizes[i]));
		if (!ic.px || !(all = realloc(all, (n + 2 + ic.w * ic.h) * sizeof *all))) break;
		all[n++] = ic.w, all[n++] = ic.h;
		/* From premultiplied to plain colours. */
		for (int k = 0; k < ic.w * ic.h; k++) {
			u32 p = ic.px[k], a = p >> 24, r = p >> 16 & 255, g = p >> 8 & 255, b = p & 255;
			all[n++] = a ? (long)(a << 24 | r * 255 / a << 16 | g * 255 / a << 8 | b * 255 / a) : 0;
		}
	}
	if (all) XChangeProperty(dpy, w->id, atoms[A_ICON], XA_CARDINAL, 32, PropModeReplace, (unsigned char *)all, n);
	free(all);
}
/* What other programs want to know about a window: its name, its machine and
 * its process. */
void win_name(Win *w, const char *name) {
	char host[128] = "bunix", *list = host;
	long pid = getpid();
	XTextProperty t;
	gethostname(host, sizeof host - 1);
	if (XStringListToTextProperty(&list, 1, &t)) XSetWMClientMachine(dpy, w->id, &t), XFree(t.value);
	XStoreName(dpy, w->id, name);
	XChangeProperty(dpy, w->id, atoms[A_NAME], atoms[A_UTF8], 8, PropModeReplace, (const unsigned char *)name, strlen(name));
	XChangeProperty(dpy, w->id, XInternAtom(dpy, "_NET_WM_PID", False), XA_CARDINAL, 32, PropModeReplace, (unsigned char *)&pid, 1);
}
