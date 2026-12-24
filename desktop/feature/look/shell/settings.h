/* SPDX-License-Identifier: 0BSD */
#ifndef SETTINGS_H
#define SETTINGS_H
#include "look.h"

typedef struct { const char *value, *text; } Choice;
/* One question with its answers, for one name in look.conf. */
typedef struct {
	const char *key, *otherwise, *title, *about;
	const Choice *choices;
	int n, cards, high, lines; /* cards: how many beside each other, and their height in % of the width; lines: columns of words */
} Group;
typedef struct { const char *id, *title, *icon, *note; const Group *groups; int n; } Page;
extern Page pages[];
extern const int npages;
void pages_open(void);
void page_picture(Canvas *c, const Group *g, int choice, Rect r);
int page_choose(const Group *g, int choice); /* 0: the shell must know */
int settings_run(const char *first);
#endif
