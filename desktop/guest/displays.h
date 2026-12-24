/* SPDX-License-Identifier: 0BSD */
#ifndef PODOS_DISPLAYS_H
#define PODOS_DISPLAYS_H

#include "x11.h"

#define MAX_DISPLAYS 16

/* Where a display is on the screen of X. A width of 0: it is off. */
struct display { int16_t x, y; uint16_t w, h; };

/* Returns how many displays there can be, with the first one. */
int displays_start(struct x11 *x);
/* Turn a display after the first one on with this size, or off (0, 0). With
 * n = 0: look whether the first one has grown. Returns a bit for each display
 * that is somewhere else now or has another size, or -1: there is no room. */
int display_set(int n, unsigned w, unsigned h);
const struct display *display_at(int n);
/* Whether this output of X is the display of the desktop. */
int display_first(uint32_t output);
/* The display at this place, or 0. */
int display_with(int x, int y);

#endif
