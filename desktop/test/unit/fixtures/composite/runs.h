/* SPDX-License-Identifier: 0BSD */
/* One control byte carries a length of 1 to 128 pixels minus one.
 * Bit 7 repeats one pixel. Otherwise the literal pixels follow. */
#ifndef WINDOW_RUNS_H
#define WINDOW_RUNS_H
#include <stdint.h>
#include <stdio.h>
#include <string.h>

static int write_runs(const uint8_t *bytes, size_t count)
{
	uint8_t encoded[65536 + 16384];
	if (count > 16384) return 0;
	size_t used = 0, at = 0;
	while (at < count) {
		size_t start = at++;
		while (at < count && at - start < 128 &&
		       !memcmp(bytes + start*4, bytes + at*4, 4)) at++;
		size_t n = at - start;
		if (n > 1) {
			encoded[used++] = 128 + n - 1;
			memcpy(encoded + used, bytes + start*4, 4);
			used += 4;
		} else {
			while (at < count && at - start < 128) {
				if (at + 1 < count && !memcmp(bytes + at*4, bytes + (at+1)*4, 4)) break;
				at++;
			}
			n = at - start;
			encoded[used++] = n - 1;
			memcpy(encoded + used, bytes + start*4, n*4);
			used += n*4;
		}
	}
	return fwrite(encoded, 1, used, stdout) == used;
}
#endif
