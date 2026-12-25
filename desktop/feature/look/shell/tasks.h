/* SPDX-License-Identifier: 0BSD */
/* tasks.c: what is in the bar: the pinned programs, then the others that run.
 * All windows of one program are one task. */
#ifndef TASKS_H
#define TASKS_H
#include "look.h"

enum { PER_TASK = 12, MAX_TASKS = 32 };
typedef struct { Window id; char title[120], cls[48], name[48]; int hidden, urgent, maxed; } Client;
typedef struct { int app, pinned, n, active, urgent; Client *win[PER_TASK]; } Task;
extern Task tasks[MAX_TASKS];
extern int ntasks;
extern Window focused;
int tasks_covered(void);              /* a window fills the screen */
int tasks_is_maxed(Window w);
void tasks_read(void);                /* the list of windows changed */
int tasks_changed(XPropertyEvent *e); /* 1: draw the bar again */
Icon task_icon(const Task *t, int size);
const char *task_name(const Task *t);
void window_show(Window w);
void window_minimise(Window w);
void window_close(Window w);
#endif
