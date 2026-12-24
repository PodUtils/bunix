/* SPDX-License-Identifier: 0BSD */
/* Settings: lines of "name value". A later file wins. */
#include "look.h"
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

struct look look = { .dpi = 96, .bar_h = 48, .icon = 24, .dock_h = 52, .dock_icon = 36, .radius = 3, .menu_radius = 3, .double_click = 500, .icons = "tela", .desktop = "files firefox pc bin" };
#define N(f) { #f, offsetof(struct look, f), 0 }
#define C(f) { #f, offsetof(struct look, f), -1 }
#define T(f) { #f, offsetof(struct look, f), sizeof look.f }
static const struct { const char *name; size_t at; int size; } keys[] = {
	N(dark), N(centre), N(island), N(bar_h), N(icon), N(dock_h), N(dock_icon), N(radius), N(menu_radius), N(round), N(double_click), N(labels), N(word), N(hem), C(bar), C(bar_line), C(bar_text),
	C(bar_dim), C(bar_hover), C(bar_press), C(bar_mark), C(hover), C(press), C(menu), C(menu_line), C(field), C(text), C(dim), C(accent), C(on_accent), C(danger), C(side),
	T(wall), T(regular), T(bold), T(pack), T(programs), T(icons), T(apps), T(wallpaper), T(pinned), T(start), T(desktop), T(user),
};
int conf_read(const char *file) {
	char line[1200], name[32], value[1100];
	FILE *f = fopen(file, "re");
	if (!f) return -1;
	while (fgets(line, sizeof line, f)) {
		if (sscanf(line, "%31s %1099[^\n]", name, value) != 2 || *name == '#') continue;
		for (size_t i = 0; i < sizeof keys / sizeof *keys; i++) {
			if (strcmp(name, keys[i].name)) continue;
			char *at = (char *)&look + keys[i].at;
			if (keys[i].size > 0) snprintf(at, keys[i].size, "%s", value);
			else if (!keys[i].size) *(int *)at = atoi(value);
			else { /* RRGGBB or AARRGGBB */
				u32 v = strtoul(value, NULL, 16);
				*(u32 *)at = strlen(value) <= 6 ? v | 0xff000000 : v;
			}
		}
	}
	fclose(f);
	return 0;
}
/* The user's file is read twice: it says light or dark, and it wins over the
 * colours of that mode. */
int conf_load(const char *dir) {
	char file[512], own[512], pack[256];
	const char *home = getenv("HOME"), *user = getenv("USER");
	if (dir != look.dir) snprintf(look.dir, sizeof look.dir, "%s", dir);
	snprintf(look.user, sizeof look.user, "%s", user ? user : "user");
	snprintf(own, sizeof own, "%s/.config/bunix/look.conf", home ? home : "");
	snprintf(file, sizeof file, "%s/shell.conf", dir);
	if (conf_read(file)) return -1;
	conf_read(own);
	snprintf(file, sizeof file, "%s/%s/shell.conf", dir, look.dark ? "dark" : "light");
	if (conf_read(file)) return -1;
	conf_read(own);
	/* Pictures exist for these sizes of text; the last one only where the build made it. */
	int dpi = look.dpi;
	look.dpi = dpi < 108 ? 96 : dpi < 132 ? 120 : dpi < 180 ? 144 : 192;
	if (look.island) look.bar_h = look.dock_h, look.icon = look.dock_icon;
	snprintf(pack, sizeof pack, "%s", look.pack);
	snprintf(look.pack, sizeof look.pack, "%.200s-%d.bico", pack, look.dpi);
	snprintf(look.programs, sizeof look.programs, "%.180s/programs/%s-%d.bico", dir, look.icons, look.dpi);
	/* A wallpaper of the user is in the system or was loaded into the home. */
	if (*look.wall && strcmp(look.wall, "system")) {
		snprintf(file, sizeof file, "%s/wall/%s.bwa", dir, look.wall);
		if (access(file, R_OK)) snprintf(file, sizeof file, "%s/.local/share/bunix/wall/%s.bwa", home ? home : "", look.wall);
		if (!access(file, R_OK)) snprintf(look.wallpaper, sizeof look.wallpaper, "%.255s", file);
	}
	return 0;
}
