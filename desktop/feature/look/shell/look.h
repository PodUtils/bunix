/* SPDX-License-Identifier: 0BSD */
/* The shell of the desktop: taskbar, start menu, desktop. One process, no
 * toolkit: each window is a picture in our memory, drawn here and put on the
 * screen with XPutImage. */
#ifndef LOOK_H
#define LOOK_H
#include <X11/Xlib.h>
#include <X11/Xutil.h>
#include <stdint.h>

typedef uint32_t u32;

/* draw.c: a picture of opaque pixels, 0xffRRGGBB. Colours are 0xAARRGGBB. */
typedef struct { u32 *px; int w, h; } Canvas;
typedef struct { int x, y, w, h; } Rect;
static inline int in_rect(Rect r, int x, int y) { return x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h; }
void draw_clip(const Rect *r); /* NULL: all */
void draw_fill(Canvas *c, Rect r, u32 colour);
void draw_round(Canvas *c, Rect r, int radius, u32 colour);
void draw_ring(Canvas *c, Rect r, int radius, u32 colour);
void draw_image(Canvas *c, const u32 *src, int w, int h, int x, int y); /* premultiplied */
void draw_icon(Canvas *c, const char *name, int size, int x, int middle, u32 colour); /* colour 0: its own */
void draw_tint(Canvas *c, const u32 *src, int w, int h, int x, int y, u32 colour); /* one colour, alpha of src */
void draw_shadow(Canvas *c, Rect r, int radius, int blur, int drop, unsigned strength);

/* text.c */
enum { REGULAR, BOLD, FACES };
int text_open(const char *regular, const char *bold);
int text_width(int face, int px, const char *s);
/* Draws s with its middle line at y, shortened to max pixels. */
int text_draw(Canvas *c, int face, int px, int x, int y, int max, u32 colour, const char *s);

/* conf.c */
struct look {
	int dpi, dark, centre, island, word, hem;   /* word: "Start" beside the mark. hem: the woven line on the bar */
	int bar_h, icon;             /* pixels at 96 dpi */
	int dock_h, dock_icon;       /* the same for the island */
	int radius, menu_radius;
	int double_click;            /* milliseconds between two clicks that are one double click */
	int round;                   /* round buttons on the windows */

	int labels;                  /* a window has its name in the bar, and a button of its own */
	u32 bar, bar_line, bar_text, bar_dim, bar_hover, bar_press, bar_mark, hover, press;
	u32 menu, menu_line, field, text, dim, accent, on_accent, danger, side;
	char dir[200], wall[64], regular[256], bold[256], pack[256], programs[256], icons[32], apps[256], wallpaper[256], pinned[1024], start[1024], desktop[128], user[64];
};
extern struct look look;
int conf_read(const char *file);
int conf_load(const char *dir); /* all settings: those of the system, of the mode, of the user */
/* n pixels at 96 dpi, on this screen */
static inline int S(int n) { return (n * look.dpi + 48) / 96; }

/* icons.c: all icons, in the sizes of this dpi, in one mapped file */
typedef struct { const u32 *px; int w, h; } Icon;
int icons_open(const char *file); /* the number of the pack: 0 signs, 1 programs, then others; or -1 */
Icon icon_in(int pack, const char *name, int size);
Icon icon_get(const char *name, int size);

/* apps.c: the programs, from the index that the build and the menu unit write */
typedef struct { char *id, *name, *about, *words, *exec, *icon, *cat, *cls; } App;
extern App *apps;
extern int napps;
int apps_open(const char *file);
int app_find(const char *id);
int app_of_class(const char *cls, const char *name);
int apps_search(const char *words, int *out, int max);
void app_run(const char *exec);

/* x.c */
typedef struct Win Win;
struct Win {
	Window id;
	int x, y, w, h, shown;
	Canvas c;
	void (*event)(Win *, XEvent *);
};
extern Display *dpy;
extern Window root;
extern int sw, sh;
enum { A_CLIENT_LIST, A_ACTIVE, A_NAME, A_VISIBLE_NAME, A_UTF8, A_STATE, A_HIDDEN, A_SKIP, A_TYPE, A_DOCK, A_DESKTOP, A_STRUT, A_CLOSE,
	A_SHOW_DESKTOP, A_ICON, A_WM_STATE, A_CHANGE, A_ATTENTION, A_WM_CLASS, A_TYPE_DIALOG, A_MAXED, A_MAXED_H, A_FRAME, A_MOVE, A_WM_CHECK, ATOMS };
extern Atom atoms[ATOMS];
int x_open(void);
int x_dpi(void);
Win *win_new(int x, int y, int w, int h, int above, void (*event)(Win *, XEvent *));
void win_place(Win *w, int x, int y, int wd, int h);
void win_show(Win *w);
void win_hide(Win *w);
void win_put(Win *w, Rect r);
void x_put(Window id, const Canvas *c, Rect r, int x, int y);
void win_below(Win *w);
void win_icon(Win *w, const char *name);
void win_name(Win *w, const char *name);
int x_grab(Win *w);
void x_ungrab(void);
void *x_prop(Window w, Atom name, Atom type, unsigned long *n);
void x_tell(Window w, Atom what, long a, long b, long c);
Win *win_of(Window id);

/* bar.c, menu.c, desk.c, list.c */
void bar_open(void);
void bar_draw(void);
void bar_windows(void);
void bar_size(void);
void bar_again(void); /* another window manager is there */
void bar_pick(int n); /* as a click on program n */
void bar_peek(void);  /* show the desktop, or the windows again */
/* keys.c, xsettings.c */
void keys_open(void);
int keys_event(XEvent *e);
void keys_moved(const XConfigureEvent *e);
int keys_moving(void);
void keys_look(void);
void xsettings_open(int dpi);
/* sound.c */
void sound_open(void);
void sound_toggle(Rect sign);
void sound_close(void);
int sound_is_open(void);
void sound_wheel(int up);
const char *sound_icon(void);
/* tray.c, note.c */
void tray_open(Window bar);
int tray_event(XEvent *e); /* 1: it was for the tray */
int tray_count(void);
void tray_place(Rect r);
void note_open(void);
void note_size(void);
int bar_minute(void);
void menu_toggle(void);
void menu_close(void);
int menu_is_open(void);
Rect bar_start(void);
void desk_open(void);
/* The folders of the PC in Linux: their place, and if the user shares one. */
const char *pc_place(void);
int pc_shared(void);
void desk_wall(Canvas *c, Rect r, int x, int y);
void desk_size(void);
void desk_lower(void);
typedef struct { const char *text, *icon; int id; } Item;
void list_open(const Item *items, int n, int x, int y, int up, void (*done)(int id));
void list_close(void);
int list_is_open(void);
#endif
