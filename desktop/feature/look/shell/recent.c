/* SPDX-License-Identifier: 0BSD */
/* The files that the user opened last. GTK programs write them to one file;
 * we read it only when the start menu opens. */
#include "recent.h"
#include <ctype.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static void unescape(char *s) {
	char *to = s;
	for (; *s; s++) {
		if (*s == '%' && isxdigit((unsigned char)s[1]) && isxdigit((unsigned char)s[2])) {
			char hex[3] = { s[1], s[2], 0 };
			*to++ = strtol(hex, NULL, 16), s += 2;
		} else if (!strncmp(s, "&amp;", 5)) {
			*to++ = '&', s += 4;
		} else {
			*to++ = *s;
		}
	}
	*to = 0;
}
static const char *icon_of(const char *path) {
	static const char *const kinds[][2] = { { ".odt .doc .docx .rtf ", "f-text" }, { ".ods .xls .xlsx .csv ", "f-table" }, { ".odp .ppt .pptx ", "f-slides" },
		{ ".pdf ", "f-pdf" }, { ".png .jpg .jpeg .gif .webp .svg .bmp ", "f-image" }, { ".mp3 .ogg .wav .flac .opus ", "f-sound" }, { ".mp4 .mkv .webm .avi .mov ", "f-video" },
		{ ".zip .tar .gz .xz .7z .rar ", "f-pack" } };
	const char *dot = strrchr(path, '.');
	char want[12];
	if (!dot || strlen(dot) > 8) return "f-plain";
	snprintf(want, sizeof want, "%s ", dot);
	for (char *p = want; *p; p++) *p = tolower((unsigned char)*p);
	for (size_t i = 0; i < sizeof kinds / sizeof *kinds; i++) if (strstr(kinds[i][0], want)) return kinds[i][1];
	return "f-plain";
}
int recent_read(Recent *out, int max) {
	const char *home = getenv("HOME");
	char name[512], line[4096], when[RECENT_MAX][32];
	int n = 0;
	snprintf(name, sizeof name, "%s/.local/share/recently-used.xbel", home ? home : "");
	FILE *f = fopen(name, "re");
	if (max > RECENT_MAX) max = RECENT_MAX;
	while (f && fgets(line, sizeof line, f)) {
		char *href = strstr(line, "<bookmark href=\"file://"), *time = strstr(line, " visited=\""), *end;
		if (!href || !time || !(end = strchr(href += 23, '"'))) continue;
		*end = 0, time += 10, time[strcspn(time, "\"")] = 0;
		int at = n;
		while (at > 0 && strcmp(time, when[at - 1]) > 0) at--; /* the newest first; the times sort as text */
		if (at >= max) continue;
		unescape(href);
		if (access(href, F_OK) || strlen(href) >= sizeof out->path) continue;
		if (n < max) n++;
		for (int i = n - 1; i > at; i--) out[i] = out[i - 1], memcpy(when[i], when[i - 1], sizeof *when);
		snprintf(when[at], sizeof *when, "%s", time);
		snprintf(out[at].path, sizeof out->path, "%s", href);
	}
	if (f) fclose(f);
	for (int i = 0; i < n; i++) {
		char *slash = strrchr(out[i].path, '/'), *up = slash;
		while (up > out[i].path && up[-1] != '/') up--;
		out[i].name = slash + 1;
		out[i].icon = icon_of(out[i].path);
		int len = slash - up;
		int at_home = home && strlen(home) == (size_t)(slash - out[i].path) && !strncmp(home, out[i].path, slash - out[i].path);
		snprintf(out[i].place, sizeof out->place, "%.*s", at_home ? 4 : len, at_home ? "Home" : up);
	}
	return n;
}
