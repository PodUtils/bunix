/* SPDX-License-Identifier: 0BSD */
#ifndef RECENT_H
#define RECENT_H
enum { RECENT_MAX = 6 };
typedef struct { char path[512], place[48]; const char *name, *icon; } Recent;
int recent_read(Recent *out, int max); /* the newest first; returns how many */
#endif
