// SPDX-License-Identifier: 0BSD
/* The first GTK program of a session loads OpenGL only to find out which two
 * visuals it can draw with later, and writes them on the root window for all
 * others (GDK_VISUALS, gdkglcontext-x11.c of GTK 3). That costs the editor
 * 100 million instructions and Mesa with LLVM in memory. X knows the answer:
 * so write it there before the first program starts. */
#include "agent.h"

#include <stdlib.h>
#include <string.h>

/* One visual of GLXGetVisualConfigs: 18 fixed values, then pairs. */
enum { ID, CLASS, RGBA, RED, GREEN, BLUE, ALPHA, TWICE = 11, STEREO, BITS, DEPTH, STENCIL, FIXED = 18 };

static uint32_t pair(const uint8_t *v, uint32_t n, uint32_t tag, uint32_t other)
{
	for (uint32_t i = FIXED; i + 1 < n; i += 2)
		if (g32(v + 4 * i) == tag) return g32(v + 4 * i + 4);
	return other;
}

/* As GTK looks first: double buffer, alpha only for the visual with 32 bits, and nothing else. */
static int fits(struct x11 *x, const uint8_t *v, uint32_t n, int alpha)
{
#define V(i) g32(v + 4 * (i))
	/* GLX gives formats with alpha to visuals of depth 24 too. */
	return x11_depth(x, V(ID)) == (alpha ? 32 : 24) && V(CLASS) == 4 /* TrueColor */ && V(RGBA) && V(RED) == 8 && V(GREEN) == 8 && V(BLUE) == 8 && V(BITS) == (alpha ? 32 : 24) &&
	       !V(ALPHA) == !alpha && V(TWICE) && !V(STEREO) && !V(DEPTH) && !V(STENCIL) &&
	       !pair(v, n, 100000 /* GLX_SAMPLE_BUFFERS */, 0) && pair(v, n, 0x20 /* GLX_VISUAL_CAVEAT_EXT */, 0x8000 /* GLX_NONE_EXT */) == 0x8000;
#undef V
}

void visuals_tell(struct x11 *x)
{
	uint8_t major = 0, *a, found[8] = { 0 };
	x11_extension(x, "GLX", &major);
	if (!major) return;
	uint8_t r[8] = { major, 14 /* GLXGetVisualConfigs */ };
	x11_send(x, r, sizeof r);
	size_t size = x11_reply(x, &a);
	if (!size) return;
	uint32_t count = g32(a + 8), n = g32(a + 12);
	if (n >= FIXED && n < 1000 && count < 10000 && size >= 32 + 4 * (size_t)n * count)
		for (uint32_t i = 0; i < count; i++) {
			const uint8_t *v = a + 32 + 4 * (size_t)n * i;
			for (int alpha = 0; alpha < 2; alpha++)
				if (!g32(found + 4 * alpha) && fits(x, v, n, alpha)) memcpy(found + 4 * alpha, v, 4);
		}
	free(a);
	if (!g32(found)) return;
	uint8_t p[24] = { 18 };
	p32(p + 4, x->root), p32(p + 8, x11_atom(x, "GDK_VISUALS")), p32(p + 12, 19 /* INTEGER */);
	p[16] = 32, p32(p + 20, 2);
	x11_send2(x, p, sizeof p, found, sizeof found);
	x11_atom(x, "GDK_VISUALS"); /* X has it now. */
}
