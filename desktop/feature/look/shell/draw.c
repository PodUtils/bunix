/* SPDX-License-Identifier: 0BSD */
#include "look.h"
#include <math.h>

/* s over d with the alpha a, 0 to 255 */
static inline u32 mix(u32 d, u32 s, unsigned a) {
	unsigned b = 255 - a;
	u32 rb = (s & 0xff00ff) * a + (d & 0xff00ff) * b + 0x800080;
	u32 g = (s >> 8 & 0xff) * a + (d >> 8 & 0xff) * b + 0x80;
	rb = (rb + (rb >> 8 & 0xff00ff)) >> 8 & 0xff00ff;
	g = (g + (g >> 8)) >> 8;
	return 0xff000000 | rb | g << 8;
}
/* Drawing outside of this part of the canvas does nothing. */
static Rect part = { 0, 0, 1 << 20, 1 << 20 };
void draw_clip(const Rect *r) { part = r ? *r : (Rect){ 0, 0, 1 << 20, 1 << 20 }; }
static Rect clip(Canvas *c, Rect r) {
	int right = r.x + r.w, low = r.y + r.h;
	if (r.x < part.x) r.x = part.x;
	if (r.y < part.y) r.y = part.y;
	if (right > part.x + part.w) right = part.x + part.w;
	if (low > part.y + part.h) low = part.y + part.h;
	r.w = right - r.x, r.h = low - r.y;
	if (r.x < 0) r.w += r.x, r.x = 0;
	if (r.y < 0) r.h += r.y, r.y = 0;
	if (r.x + r.w > c->w) r.w = c->w - r.x;
	if (r.y + r.h > c->h) r.h = c->h - r.y;
	return r;
}
void draw_fill(Canvas *c, Rect r, u32 colour) {
	unsigned a = colour >> 24;
	r = clip(c, r);
	if (r.w <= 0 || !a) return;
	for (int y = 0; y < r.h; y++) {
		u32 *p = c->px + (r.y + y) * c->w + r.x;
		if (a == 255) for (int x = 0; x < r.w; x++) p[x] = colour;
		else for (int x = 0; x < r.w; x++) p[x] = mix(p[x], colour, a);
	}
}
/* How much of the pixel (x, y) is in a corner of this radius: 0 to 255. */
static unsigned cover(int x, int y, float radius) {
	float dx = radius - x - .5f, dy = radius - y - .5f, d = radius - sqrtf(dx * dx + dy * dy) + .5f;
	return d <= 0 ? 0 : d >= 1 ? 255 : (unsigned)(d * 255);
}
static void dot(Canvas *c, int x, int y, u32 colour, unsigned a) {
	if (x < 0 || y < 0 || x >= c->w || y >= c->h || !a || !in_rect(part, x, y)) return;
	u32 *p = c->px + y * c->w + x;
	*p = mix(*p, colour, a * (colour >> 24) / 255);
}
void draw_round(Canvas *c, Rect r, int radius, u32 colour) {
	if (radius * 2 > r.w) radius = r.w / 2;
	if (radius * 2 > r.h) radius = r.h / 2;
	draw_fill(c, (Rect){ r.x, r.y + radius, r.w, r.h - 2 * radius }, colour);
	draw_fill(c, (Rect){ r.x + radius, r.y, r.w - 2 * radius, radius }, colour);
	draw_fill(c, (Rect){ r.x + radius, r.y + r.h - radius, r.w - 2 * radius, radius }, colour);
	for (int y = 0; y < radius; y++)
		for (int x = 0; x < radius; x++) {
			unsigned a = cover(x, y, radius);
			int right = r.x + r.w - 1 - x, low = r.y + r.h - 1 - y;
			dot(c, r.x + x, r.y + y, colour, a);
			dot(c, right, r.y + y, colour, a);
			dot(c, r.x + x, low, colour, a);
			dot(c, right, low, colour, a);
		}
}
void draw_ring(Canvas *c, Rect r, int radius, u32 colour) {
	draw_fill(c, (Rect){ r.x + radius, r.y, r.w - 2 * radius, 1 }, colour);
	draw_fill(c, (Rect){ r.x + radius, r.y + r.h - 1, r.w - 2 * radius, 1 }, colour);
	draw_fill(c, (Rect){ r.x, r.y + radius, 1, r.h - 2 * radius }, colour);
	draw_fill(c, (Rect){ r.x + r.w - 1, r.y + radius, 1, r.h - 2 * radius }, colour);
	for (int y = 0; y < radius; y++)
		for (int x = 0; x < radius; x++) {
			unsigned out = cover(x, y, radius), in = x && y ? cover(x - 1, y - 1, radius - 1) : 0, a = out > in ? out - in : 0;
			int right = r.x + r.w - 1 - x, low = r.y + r.h - 1 - y;
			dot(c, r.x + x, r.y + y, colour, a);
			dot(c, right, r.y + y, colour, a);
			dot(c, r.x + x, low, colour, a);
			dot(c, right, low, colour, a);
		}
}
void draw_image(Canvas *c, const u32 *src, int w, int h, int x, int y) {
	Rect r = clip(c, (Rect){ x, y, w, h });
	for (int j = 0; j < r.h; j++) {
		const u32 *s = src + (r.y - y + j) * w + (r.x - x);
		u32 *p = c->px + (r.y + j) * c->w + r.x;
		for (int i = 0; i < r.w; i++) {
			unsigned a = s[i] >> 24;
			if (a == 255) p[i] = s[i];
			else if (a) p[i] = mix(p[i], 0, a) + (s[i] & 0xffffff);
		}
	}
}
void draw_tint(Canvas *c, const u32 *src, int w, int h, int x, int y, u32 colour) {
	Rect r = clip(c, (Rect){ x, y, w, h });
	for (int j = 0; j < r.h; j++) {
		const u32 *s = src + (r.y - y + j) * w + (r.x - x);
		u32 *p = c->px + (r.y + j) * c->w + r.x;
		for (int i = 0; i < r.w; i++)
			if (s[i] >> 24) p[i] = mix(p[i], colour, (s[i] >> 24) * (colour >> 24) / 255);
	}
}
/* A soft shadow round r. There is no compositor: c already holds the picture
 * of the screen below, so the shadow is right until something moves there. */
void draw_shadow(Canvas *c, Rect r, int radius, int blur, int drop, unsigned strength) {
	Rect o = clip(c, (Rect){ r.x - blur, r.y - blur, r.w + 2 * blur, r.h + 2 * blur + drop });
	int x0 = r.x + radius, x1 = r.x + r.w - 1 - radius, y0 = r.y + drop + radius, y1 = r.y + r.h + drop - 1 - radius;
	for (int y = o.y; y < o.y + o.h; y++)
		for (int x = o.x; x < o.x + o.w; x++) {
			if (y >= r.y + radius && y < r.y + r.h - radius && x == r.x) x = r.x + r.w;
			if (x >= o.x + o.w) break;
			int dx = x < x0 ? x0 - x : x > x1 ? x - x1 : 0, dy = y < y0 ? y0 - y : y > y1 ? y - y1 : 0;
			float d = (dx && dy ? sqrtf(dx * dx + dy * dy) : dx + dy) - radius, f = 1 - (d < 0 ? 0 : d) / blur;
			if (f > 0) c->px[y * c->w + x] = mix(c->px[y * c->w + x], 0, (unsigned)(f * f * strength));
		}
}
