/* SPDX-License-Identifier: 0BSD */
/* For product.ts: a window of 600x400 that prints each key and button that it
 * gets, "TIME key|button [up ]CODE at X Y", with the time of the X server. */
#include <poll.h>
#include <stdio.h>

#include "../guest/x11.h"

int main(void)
{
	static struct x11 x;
	uint8_t r[40] = { 1 }, e[32];
	setvbuf(stdout, NULL, _IOLBF, 0);
	if (x11_open(&x)) return 1;
	uint32_t w = x.id_base | 1;
	p32(r + 4, w), p32(r + 8, x.root), p16(r + 12, 0), p16(r + 14, 0), p16(r + 16, 600), p16(r + 18, 400), p16(r + 20, 0), p16(r + 22, 1);
	p32(r + 28, 0x800 | 2), p32(r + 32, 0xffffff), p32(r + 36, 1 | 2 | 4 | 8);
	x11_send(&x, r, 40);
	uint8_t n[24] = { 18, 0 };
	p32(n + 4, w), p32(n + 8, 39), p32(n + 12, 31), n[16] = 8, p32(n + 20, 6);
	x11_send2(&x, n, 24, "evshow", 6);
	uint8_t m[8] = { 8 };
	p32(m + 4, w);
	x11_send(&x, m, 8);
	for (;;) {
		while (x11_event(&x, e)) {
			int t = e[0] & 0x7f;
			if (t >= 2 && t <= 5) printf("%u %s%s %u at %d %d\n", g32(e + 4), t < 4 ? "key" : "button", t % 2 ? " up" : "", e[1], (int16_t)g16(e + 24), (int16_t)g16(e + 26));
		}
		struct pollfd p = { x.fd, POLLIN, 0 };
		poll(&p, 1, -1);
		if (x11_read(&x)) return 0;
	}
}
