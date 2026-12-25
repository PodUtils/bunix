/* SPDX-License-Identifier: 0BSD */
/* The desktop below all windows: the wallpaper and a few large icons. It keeps
 * no picture of the screen: what a window uncovers is drawn again from the
 * file of the wallpaper, which has one byte for each pixel and is only mapped,
 * so the kernel can drop it at any time. No size needs another picture: the
 * build makes three, and the screen shows a part of the one that covers it. */
#include "look.h"
#include <dirent.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

enum { BAND = 64, PARTS = 3 };
/* The file: "BWA2", 1 if its left side is dark, then the pictures: width,
 * height, place; then 256 colours, then the pixels. */
struct wall { char magic[4]; u32 dark; struct { u32 w, h, at; } part[PARTS]; u32 colour[256]; };
static Window win;
static const struct wall *wall;
static size_t wall_size;
static int part, hot = -1, marked = -1;
static Time last;
static u32 *band;
/* What can be on the desktop; `desktop` of the settings names what is there. */
static const struct { const char *id, *icon, *text, *exec; } all[] = {
	{ "files", "folder-home", "Files", "pcmanfm" },
	{ "firefox", "firefox-esr", "Firefox", "firefox-esr" },
	{ "pc", "folder-pc", "PC folders", "pcmanfm \"$HOME/PC\"" },
	{ "bin", "user-trash", "Recycle Bin", "pcmanfm trash:///" },
};
enum { MOST = sizeof all / sizeof *all };
static int spots[MOST], nspots;

/* Debian has the version with long support, and the other systems the normal one. */
static int browser(void) {
	int i = app_find("firefox-esr");
	return i >= 0 ? i : app_find("firefox");
}

static Rect spot(int i) { return (Rect){ S(12), S(12) + i * S(96), S(96), S(92) }; }

/* The part r of the screen into the canvas at (x, y). The right side of the
 * wallpaper stays at the right side of the screen, the middle in the middle. */
void desk_wall(Canvas *c, Rect r, int x, int y) {
	int w = wall ? wall->part[part].w : 0, h = wall ? wall->part[part].h : 0, ox = w - sw, oy = (h - sh) / 2;
	const unsigned char *px = wall ? (const unsigned char *)wall + wall->part[part].at : NULL;
	for (int j = 0; j < r.h; j++) {
		u32 *to = c->px + (y + j) * c->w + x;
		int sy = r.y + j + oy;
		if (sy < 0) sy = 0;
		if (sy >= h) sy = h - 1;
		int i = 0;
		if (!px) { while (i < r.w) to[i++] = 0xff000000 | look.side; continue; }
		const unsigned char *from = px + (size_t)sy * w + r.x + ox;
		/* A screen that is wider than the picture repeats its left edge. */
		for (; i < r.w && r.x + ox + i < 0; i++) to[i] = wall->colour[px[(size_t)sy * w]];
		for (; i < r.w; i++) to[i] = wall->colour[from[i]];
	}
}
static void draw_spot(Canvas *c, int i, int x, int y) {
	Rect s = spot(i);
	s.x -= x, s.y -= y;
	u32 ink = wall && !wall->dark ? 0xff21292b : 0xffffffff;
	if (i == hot || i == marked) draw_round(c, s, S(look.radius), (ink & 0xffffff) | (i == marked ? 0x30000000 : 0x18000000));
	draw_icon(c, all[spots[i]].icon, S(48), s.x + (s.w - S(48)) / 2, s.y + S(34), 0);
	int tw = text_width(REGULAR, S(14), all[spots[i]].text), tx = tw > s.w ? s.x : s.x + (s.w - tw) / 2, ty = s.y + S(74);
	if (wall && wall->dark) text_draw(c, REGULAR, S(14), tx + 1, ty + 1, s.w, 0x90000000, all[spots[i]].text);
	text_draw(c, REGULAR, S(14), tx, ty, s.w, ink, all[spots[i]].text);
}
static void paint(Rect r) {
	if (r.x + r.w > sw) r.w = sw - r.x;
	if (r.y + r.h > sh) r.h = sh - r.y;
	for (int y = r.y, h; y < r.y + r.h; y += h) {
		h = r.y + r.h - y < BAND ? r.y + r.h - y : BAND;
		Canvas c = { band, r.w, h };
		desk_wall(&c, (Rect){ r.x, y, r.w, h }, 0, 0);
		for (int i = 0; i < nspots; i++) {
			Rect s = spot(i);
			if (r.x < s.x + s.w && y < s.y + s.h && r.x + r.w > s.x && y + h > s.y) draw_spot(&c, i, r.x, y);
		}
		x_put(win, &c, (Rect){ 0, 0, r.w, h }, r.x, y);
	}
}
static void on_menu(int id) {
	if (id == 1) app_run("pcmanfm");
	if (id == 2) app_run("lxterminal");
	if (id == 3) app_run("web-desktop-shell settings wallpaper");
	if (id == 4) app_run("web-desktop-shell settings");
}
static void event(Win *w, XEvent *e) {
	(void)w;
	int at = -1, old = hot, x = e->xbutton.x, y = e->xbutton.y;
	if (e->type == Expose) return paint((Rect){ e->xexpose.x, e->xexpose.y, e->xexpose.width, e->xexpose.height });
	if (e->type != MotionNotify && e->type != ButtonPress && e->type != LeaveNotify) return;
	for (int i = 0; i < nspots && e->type != LeaveNotify; i++) if (in_rect(spot(i), x, y)) at = i;
	if (at != hot) {
		hot = at;
		if (old >= 0) paint(spot(old));
		if (hot >= 0) paint(spot(hot));
	}
	if (e->type != ButtonPress) return;
	menu_close(), list_close(), sound_close();
	if (e->xbutton.button == 3) {
		static const Item menu[] = { { "Open Files", "s-folder", 1 }, { "Open a terminal", "s-terminal", 2 }, { 0 },
			{ "Change the wallpaper", "s-image", 3 }, { "Size of text and icons", "s-monitor", 4 }, { "Settings", "s-settings", 4 } };
		return list_open(menu, 6, x, y, 0, on_menu);
	}
	if (e->xbutton.button != 1) return;
	int twice = at >= 0 && at == marked && e->xbutton.time - last < (Time)look.double_click;
	old = marked, marked = at, last = e->xbutton.time;
	if (old >= 0) paint(spot(old));
	if (at >= 0) paint(spot(at));
	if (twice) {
		int app = strcmp(all[spots[at]].id, "firefox") ? -1 : browser();
		app_run(app >= 0 ? apps[app].exec : all[spots[at]].exec), last = 0;
	}
}
/* The smallest picture that covers the screen, or the largest one. */
static void choose(void) {
	for (part = 0; wall && part < PARTS - 1; part++) if ((int)wall->part[part].w >= sw && (int)wall->part[part].h >= sh) break;
	free(band);
	if (!(band = malloc(sw * BAND * 4))) abort();
}
/* The screen has another size. Only what is new is drawn by the events. */
void desk_size(void) {
	choose();
	XMoveResizeWindow(dpy, win, 0, 0, sw, sh);
	paint((Rect){ 0, 0, sw, sh });
}
/* The page puts each folder of the PC that the user shares into this one. */
const char *pc_place(void) {
	static char path[400];
	const char *home = getenv("HOME");
	return snprintf(path, sizeof path, "%s/PC", home ? home : ""), path;
}
int pc_shared(void) {
	int n = 0;
	DIR *d = opendir(pc_place());
	for (struct dirent *e; d && !n && (e = readdir(d));) n = e->d_name[0] != '.';
	if (d) closedir(d);
	return n;
}
/* An icon for something that is not there would do nothing. */
static int is_there(const char *id) {
	if (!strcmp(id, "firefox")) return browser() >= 0;
	return strcmp(id, "pc") || pc_shared();
}
void desk_open(void) {
	struct stat st;
	int fd = open(look.wallpaper, O_RDONLY | O_CLOEXEC);
	if (fd >= 0 && !fstat(fd, &st) && (size_t)st.st_size > sizeof *wall) {
		const struct wall *p = mmap(NULL, wall_size = st.st_size, PROT_READ, MAP_PRIVATE, fd, 0);
		int good = p != MAP_FAILED && !memcmp(p->magic, "BWA2", 4);
		for (int i = 0; good && i < PARTS; i++) good = p->part[i].w - 1 < 8192 && p->part[i].h - 1 < 8192 && p->part[i].at + (size_t)p->part[i].w * p->part[i].h <= wall_size;
		if (good) wall = p;
	}
	if (fd >= 0) close(fd);
	choose();
	char list[sizeof look.desktop], *p = list, *id;
	snprintf(list, sizeof list, "%s", look.desktop);
	while ((id = strsep(&p, " "))) for (int i = 0; i < MOST && nspots < MOST; i++) if (!strcmp(all[i].id, id) && is_there(id)) spots[nspots++] = i;
	win = win_new(0, 0, sw, sh, 1, event)->id;
	XLowerWindow(dpy, win);
	XMapWindow(dpy, win);
	XLowerWindow(dpy, win);
}
void desk_lower(void) { XLowerWindow(dpy, win); }
