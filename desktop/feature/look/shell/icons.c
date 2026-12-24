/* SPDX-License-Identifier: 0BSD */
/* A pack: "BICO", the number of icons, then for each its name (48 bytes), its
 * width and height and the place of its pixels. All sizes are made in the
 * build. There are two: signs and folders in the colours of the mode, and the
 * programs in the set of icons that the user likes. */
#include "look.h"
#include <fcntl.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

struct entry { char name[48]; uint16_t w, h; u32 at; };
static struct { const char *at; u32 count; } packs[8];
static int npacks;

int icons_open(const char *file) {
	struct stat st;
	int fd = open(file, O_RDONLY | O_CLOEXEC);
	if (fd < 0) return -1;
	if (npacks == 8) return close(fd), -1;
	void *p = fstat(fd, &st) || st.st_size < 8 ? MAP_FAILED : mmap(NULL, st.st_size, PROT_READ, MAP_PRIVATE, fd, 0);
	close(fd);
	if (p == MAP_FAILED || memcmp(p, "BICO", 4)) return -1;
	u32 n = ((const u32 *)p)[1];
	const struct entry *e = (const struct entry *)((const char *)p + 8);
	if (n > (st.st_size - 8) / sizeof *e) return -1;
	for (u32 i = 0; i < n; i++)
		if (e[i].w > 1024 || e[i].h > 512 || e[i].at & 3 || (uint64_t)e[i].at + (uint64_t)e[i].w * e[i].h * 4 > (uint64_t)st.st_size || e[i].name[47]) return -1;
	packs[npacks].at = p, packs[npacks++].count = n;
	return npacks - 1;
}
/* The icon in this size, or in the nearest size that pack k has. */
Icon icon_in(int k, const char *name, int size) {
	const struct entry *best = NULL, *e = k >= 0 && k < npacks ? (const struct entry *)(packs[k].at + 8) : NULL;
	for (u32 i = 0; e && i < packs[k].count; i++) {
		if (strncmp(e[i].name, name, 47)) continue;
		int d = (int)e[i].h - size, b = best ? (int)best->h - size : 9999;
		if (d * d < b * b) best = &e[i];
	}
	return best ? (Icon){ (const u32 *)(packs[k].at + best->at), best->w, best->h } : (Icon){ 0 };
}
/* From the programs, else from the signs, else the picture for any program. */
Icon icon_get(const char *name, int size) {
	Icon i = icon_in(1, name, size);
	if (!i.px) i = icon_in(0, name, size);
	return i.px || !strcmp(name, "program") ? i : icon_get("program", size);
}
void draw_icon(Canvas *c, const char *name, int size, int x, int middle, u32 colour) {
	Icon ic = icon_get(name, size);
	if (!ic.px) return;
	if (colour) draw_tint(c, ic.px, ic.w, ic.h, x, middle - ic.h / 2, colour);
	else draw_image(c, ic.px, ic.w, ic.h, x, middle - ic.h / 2);
}
