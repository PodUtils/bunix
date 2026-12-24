// SPDX-License-Identifier: 0BSD
/* The driver of GLX for the X server of the desktop, and only for it: a list of
 * formats. X never draws with OpenGL here. Each program brings its own Mesa
 * and sends finished pictures (direct rendering); contexts in the server are
 * off in X since 1.17. But X wants a driver at its start for the list, and the
 * one of Mesa loads its renderer and LLVM: 135 MB in the tab and 1.5 s, also
 * for a user without any program with OpenGL.
 *
 * X finds this file by LIBGL_DRIVERS_PATH (web-desktop-x.service). The programs
 * do not see that variable. The list is the one of llvmpipe in Mesa 25.0 on the
 * arm64 image, where X makes the same visuals of it as with Mesa's driver
 * (Mesa has fewer for some other screens). A program takes what its own Mesa
 * has too, so a longer or a shorter list does no harm. test: input.ts, opengl.
 *
 * The interface is dri_interface.h of Mesa: the extensions DRI_Core 1 and
 * DRI_SWRast 5, as glx/glxdriswrast.c of the X server uses them. */
#include <stddef.h>
#include <stdint.h>

extern void *calloc(size_t n, size_t size);

struct ext { const char *name; int version; };
struct format { uint8_t bits, red, green, blue, alpha, srgb, red_shift, green_shift, alpha_shift; uint32_t masks[4]; };
struct config { const struct format *f; uint8_t depth, stencil, samples, twice; };

static const struct format formats[] = {
	{ 32, 10, 10, 10, 2, 0, 20, 10, 30, { 0x3ff00000, 0xffc00, 0x3ff, 0xc0000000 } },
	{ 30, 10, 10, 10, 0, 0, 20, 10, 0, { 0x3ff00000, 0xffc00, 0x3ff, 0 } },
	{ 32, 8, 8, 8, 8, 0, 16, 8, 24, { 0xff0000, 0xff00, 0xff, 0xff000000 } },
	{ 32, 8, 8, 8, 8, 1, 16, 8, 24, { 0xff0000, 0xff00, 0xff, 0xff000000 } },
	{ 24, 8, 8, 8, 0, 0, 16, 8, 0, { 0xff0000, 0xff00, 0xff, 0 } },
	{ 24, 8, 8, 8, 0, 1, 16, 8, 0, { 0xff0000, 0xff00, 0xff, 0 } },
	{ 16, 5, 6, 5, 0, 0, 11, 5, 0, { 0xf800, 0x7e0, 0x1f, 0 } },
	{ 16, 5, 6, 5, 0, 1, 11, 5, 0, { 0xf800, 0x7e0, 0x1f, 0 } },
	{ 16, 5, 5, 5, 1, 0, 10, 5, 15, { 0x7c00, 0x3e0, 0x1f, 0x8000 } },
};
static const uint8_t depths[][2] = { { 0, 0 }, { 16, 0 }, { 24, 0 }, { 24, 8 } };
#define COUNT(a) (sizeof(a) / sizeof *(a))

/* __DRI_ATTRIB_*, 0 to 53. */
static int attribute(const struct config *c, int i, unsigned *a, unsigned *v)
{
	const struct format *f = c->f;
	if (i < 0 || i > 53) return 0;
	*a = i, *v = 0;
	switch (i) {
	case 1: *v = f->bits; break;
	case 3: *v = f->red; break;
	case 4: *v = f->green; break;
	case 5: *v = f->blue; break;
	case 7: *v = f->alpha; break;
	case 9: *v = c->depth; break;
	case 10: *v = c->stencil; break;
	case 15: *v = c->samples > 0; break;
	case 16: *v = c->samples; break;
	case 17: case 19: case 43: case 44: case 47: *v = 1; break; /* RGBA, conformant, texture from a pixmap, Y */
	case 20: *v = c->twice; break;
	case 23: case 24: *v = 0x8000; break; /* GLX_NONE: not transparent */
	case 25: case 26: case 27: case 28: *v = ~0u; break;
	case 30: case 31: case 32: case 33: *v = f->masks[i - 30]; break;
	case 40: *v = 0x8063; break; /* GLX_SWAP_UNDEFINED_OML */
	case 41: *v = 0x7fffffff; break;
	case 46: *v = 7; break; /* textures of 1D, 2D and rectangles */
	case 48: *v = f->srgb; break;
	case 50: *v = f->red_shift; break;
	case 51: *v = f->green_shift; break;
	case 53: *v = f->alpha_shift; break;
	}
	return 1;
}

static int get(const void *c, unsigned want, unsigned *v)
{
	unsigned a;
	return attribute(c, (int)want, &a, v);
}

static int by_index(const void *c, int i, unsigned *a, unsigned *v) { return attribute(c, i, a, v); }

static char some;
static const struct ext flush = { "DRI_FlushControl", 1 };
static const struct ext *none[] = { &flush, NULL };
static const struct ext **screen_extensions(void *s) { return (void)s, none; }
static void nothing(void *p) { (void)p; }
static void *drawable(void *s, const void *c, void *p) { return (void)s, (void)c, (void)p, &some; }
static void *no_context(void *s, const void *c, void *share, void *p) { return (void)s, (void)c, (void)share, (void)p, NULL; }
static int no_copy(void *to, void *from, unsigned long m) { return (void)to, (void)from, (void)m, 0; }
static int no_bind(void *c, void *d, void *r) { return (void)c, (void)d, (void)r, 0; }
static int no_unbind(void *c) { return (void)c, 0; }

/* X gives each one back with free(). */
static void *screen(int n, const struct ext **loader, const void ***out, void *p)
{
	const void **list = calloc(COUNT(formats) * 2 * COUNT(depths) * 2 + 1, sizeof *list);
	size_t at = 0;
	(void)n, (void)loader, (void)p;
	if (!list) return NULL;
	for (size_t f = 0; f < COUNT(formats); f++)
		for (int samples = 0; samples <= 4; samples += 4)
			for (size_t d = 0; d < COUNT(depths); d++)
				for (int twice = 0; twice < 2; twice++) {
					struct config *c = calloc(1, sizeof *c);
					if (!c) return NULL;
					*c = (struct config){ &formats[f], depths[d][0], depths[d][1], samples, twice };
					list[at++] = c;
				}
	*out = list;
	return &some;
}

static const struct {
	struct ext base;
	void *(*unused)(void);
	void (*destroy_screen)(void *);
	const struct ext **(*extensions)(void *);
	int (*get)(const void *, unsigned, unsigned *);
	int (*by_index)(const void *, int, unsigned *, unsigned *);
	void *(*unused_drawable)(void);
	void (*destroy_drawable)(void *);
	void (*swap)(void *);
	void *(*context)(void *, const void *, void *, void *);
	int (*copy)(void *, void *, unsigned long);
	void (*destroy_context)(void *);
	int (*bind)(void *, void *, void *);
	int (*unbind)(void *);
} core = { { "DRI_Core", 1 }, NULL, nothing, screen_extensions, get, by_index, NULL, nothing, nothing, no_context, no_copy, nothing, no_bind, no_unbind };

static const struct {
	struct ext base;
	void *(*screen)(int, const struct ext **, const void ***, void *);
	void *(*drawable)(void *, const void *, void *);
	void *more[8];
} swrast = { { "DRI_SWRast", 5 }, screen, drawable, { NULL } };

__attribute__((visibility("default"))) const struct ext **__driDriverGetExtensions_swrast(void)
{
	static const struct ext *all[] = { &core.base, &swrast.base, NULL };
	return all;
}
