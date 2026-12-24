/* SPDX-License-Identifier: 0BSD */
/* Text with FreeType alone. fontconfig and Xft would read their settings and
 * caches at each start; here the build names the two font files. */
#include "look.h"
#include <ft2build.h>
#include <stdlib.h>
#include <string.h>
#include FT_FREETYPE_H

struct glyph { u32 key; short x, y, w, h, step; unsigned char *px; };
static FT_Library lib;
static FT_Face faces[FACES];
static int face_px[FACES];
static struct glyph *slots[1024];

int text_open(const char *regular, const char *bold) {
	if (FT_Init_FreeType(&lib) || FT_New_Face(lib, regular, 0, &faces[REGULAR])) return -1;
	if (FT_New_Face(lib, bold, 0, &faces[BOLD])) faces[BOLD] = faces[REGULAR];
	return 0;
}
/* The next character of UTF-8, or 0 at the end. A wrong byte is a "?". */
static u32 next(const char **s) {
	const unsigned char *p = (const unsigned char *)*s;
	u32 c = *p;
	int more = c < 0x80 ? 0 : c >= 0xf0 ? 3 : c >= 0xe0 ? 2 : c >= 0xc0 ? 1 : -1;
	if (!c) return 0;
	if (more < 0) return ++*s, '?';
	if (more) c &= 0x3f >> more;
	for (p++; more; more--, p++) {
		if ((*p & 0xc0) != 0x80) { c = '?'; break; }
		c = c << 6 | (*p & 0x3f);
	}
	*s = (const char *)p;
	return c;
}
static struct glyph *glyph(int face, int px, u32 c) {
	u32 key = c | (u32)face << 21 | (u32)px << 22;
	struct glyph **slot = &slots[(key * 2654435761u) >> 22], *g = *slot;
	if (g && g->key == key) return g;
	if (g) free(g->px);
	else if (!(g = *slot = malloc(sizeof *g))) abort();
	memset(g, 0, sizeof *g);
	g->key = key;
	FT_Face f = faces[face];
	if (face_px[face] != px) FT_Set_Pixel_Sizes(f, 0, face_px[face] = px);
	if (FT_Load_Char(f, c, FT_LOAD_RENDER | FT_LOAD_TARGET_LIGHT)) return g;
	FT_GlyphSlot s = f->glyph;
	g->x = s->bitmap_left, g->y = s->bitmap_top, g->w = s->bitmap.width, g->h = s->bitmap.rows;
	g->step = (s->advance.x + 32) >> 6;
	if ((g->px = malloc(g->w * g->h + 1)))
		for (int y = 0; y < g->h; y++) memcpy(g->px + y * g->w, s->bitmap.buffer + y * s->bitmap.pitch, g->w);
	return g;
}
int text_width(int face, int px, const char *s) {
	int w = 0;
	for (u32 c; (c = next(&s));) w += glyph(face, px, c)->step;
	return w;
}
int text_draw(Canvas *c, int face, int px, int x, int y, int max, u32 colour, const char *s) {
	int cut = max > 0 && text_width(face, px, s) > max, end = x + max, dots = cut ? glyph(face, px, 0x2026)->step : 0, from = x;
	y += px * 36 / 100; /* the base line: half of the height of a capital below the middle */
	for (u32 ch; (ch = next(&s));) {
		struct glyph *g = glyph(face, px, ch);
		if (cut && x + g->step + dots > end) g = glyph(face, px, 0x2026), s = "";
		for (int j = 0; g->px && j < g->h; j++) {
			int py = y - g->y + j;
			if (py < 0 || py >= c->h) continue;
			u32 *p = c->px + py * c->w + x + g->x;
			for (int i = 0; i < g->w; i++) {
				unsigned a = g->px[j * g->w + i] * (colour >> 24) / 255, b = 255 - a;
				if (!a || x + g->x + i < 0 || x + g->x + i >= c->w) continue;
				u32 rb = ((colour & 0xff00ff) * a + (p[i] & 0xff00ff) * b) >> 8 & 0xff00ff;
				u32 gg = ((colour >> 8 & 0xff) * a + (p[i] >> 8 & 0xff) * b) & 0xff00;
				p[i] = 0xff000000 | rb | gg;
			}
		}
		x += g->step;
	}
	return x - from;
}
