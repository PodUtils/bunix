/* SPDX-License-Identifier: 0BSD */
/* What the parts of the window code share: windows.c has the orders of the
 * page and where the windows are, and window-tell.c says to the page what they
 * are. */
#ifndef PODOS_WINDOWS_H
#define PODOS_WINDOWS_H

#include "x11.h"

enum { ATOM = 4, CARDINAL = 6, STRING = 31, WM_CLASS = 67, WM_NAME = 39, WM_NORMAL_HINTS = 40, WINDOW = 33, WM_TRANSIENT_FOR = 68 };
extern struct atoms { uint32_t list, active, name, utf8, pid, icon, type, dock, desktop, splash, state, full, hidden, wide, tall, hints, close, move, home, mark, frame; } A;

struct win {
	uint32_t id, parent, pid;
	int16_t x, y;
	uint16_t w, h;
	/* What the program says of its size; 0: nothing. */
	struct sizes { uint16_t least_w, least_h, most_w, most_h, step_w, step_h, base_w, base_h; } size;
	uint8_t seen, dialog, full, large, skip, told_icon;
	/* It draws its frame itself, and leaves the edge away only when it is large. */
	uint8_t edge;
	uint32_t said;
	uint8_t mark[8];
};

extern struct x11 windows_x;
/* The value of a property without its header, or 0: then *r is NULL. Free *r; the value begins at *r + 32. */
size_t get(uint32_t id, uint32_t atom, uint32_t type, uint32_t from, uint32_t longs, uint8_t **r);
uint32_t get32(uint32_t id, uint32_t atom, uint32_t type);
/* window-size.c */
/* A message for the window manager. */
void tell(uint32_t id, uint32_t type, uint32_t a, uint32_t b, uint32_t c, uint32_t d, uint32_t e);
void move_to(uint32_t id, int x, int y, unsigned w, unsigned h);
void sizes_of(struct win *w);
void suit(const struct win *w, unsigned *width, unsigned *height);
void frame_of(const struct win *w, unsigned side[4]);
void bare(struct win *w, int on);
/* The display on which a window belongs: that of its program, for a dialog that of its parent. */
int home(struct win *w);
/* Tell the page what this window is, if that is new, and its picture. */
void say_window(struct win *w);
void say_icon(struct win *w);

#endif
