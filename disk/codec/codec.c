/* SPDX-License-Identifier: 0BSD */
/*
 * The codec of the disk: LZ4 block format, XXH32 and a scan for zero blocks.
 * build.sh compiles this file to WebAssembly. The module has no imports and
 * no allocator: the caller owns the memory above __heap_base.
 *
 * A copy can write up to 32 bytes after the end of its data. Each buffer
 * thus has 32 spare bytes at its end.
 */
#include <wasm_simd128.h>

typedef unsigned char u8;
typedef unsigned short u16;
typedef unsigned int u32;
typedef unsigned long long u64;

#define EXPORT(name) __attribute__((export_name(#name))) name
#define HASH_LOG 13
#define MIN_MATCH 4
/* The format wants 5 literals at the end, and no match in the last 12 bytes. */
#define END_LITERALS 5
#define END_NO_MATCH 12

static u16 table[1 << HASH_LOG];

static inline u32 r32(const u8 *p) { u32 v; __builtin_memcpy(&v, p, 4); return v; }
static inline u64 r64(const u8 *p) { u64 v; __builtin_memcpy(&v, p, 8); return v; }
static inline void w16(u8 *p, u32 v) { p[0] = (u8)v; p[1] = (u8)(v >> 8); }
/* The place in the table for the 5 bytes at p. It reads 8 bytes. */
static inline u32 slot(const u8 *p) { return (u32)(((r64(p) << 24) * 889523592379ull) >> (64 - HASH_LOG)); }

/* Copy n bytes in steps of 16. It can write 16 bytes too many. */
static inline void copy16(u8 *d, const u8 *s, u32 n)
{
	u8 *e = d + n;
	do {
		wasm_v128_store(d, wasm_v128_load(s));
		d += 16;
		s += 16;
	} while (d < e);
}

static inline u32 match_length(const u8 *a, const u8 *b, const u8 *end)
{
	const u8 *s = a;
	while (a + 8 <= end) {
		u64 d = r64(a) ^ r64(b);
		if (d)
			return (u32)(a - s) + (u32)(__builtin_ctzll(d) >> 3);
		a += 8;
		b += 8;
	}
	while (a < end && *a == *b) {
		a++;
		b++;
	}
	return (u32)(a - s);
}

static inline u8 *put_length(u8 *op, u32 n)
{
	while (n >= 255) {
		*op++ = 255;
		n -= 255;
	}
	*op++ = (u8)n;
	return op;
}

/*
 * Compress n bytes (at most 65536). The result is the compressed length, or
 * 0 if it is more than cap.
 */
u32 EXPORT(compress)(const u8 *src, u32 n, u8 *dst, u32 cap)
{
	const u8 *ip = src, *anchor = src, *end = src + n;
	u8 *op = dst, *oend = dst + cap;
	u32 lit;

	if (n > 65536)
		return 0;
	if (n > END_NO_MATCH) {
		const u8 *last = end - END_NO_MATCH, *match_end = end - END_LITERALS;

		__builtin_memset(table, 0, sizeof table);
		ip++;
		for (;;) {
			const u8 *m;
			u32 skip = 1 << 6, len, h = slot(ip);
			const u8 *next = ip;

			/* The hash of the next place is ready before it is necessary: this doubles the speed. */
			for (;;) {
				ip = next;
				/* Data that does not compress: go faster and faster. */
				next += skip++ >> 6;
				if (next > last + 1)
					goto tail;
				m = src + table[h];
				table[h] = (u16)(ip - src);
				h = slot(next);
				if (r32(m) == r32(ip))
					break;
			}
			while (ip > anchor && m > src && ip[-1] == m[-1]) {
				ip--;
				m--;
			}
			lit = (u32)(ip - anchor);
			len = match_length(ip + MIN_MATCH, m + MIN_MATCH, match_end);
			if ((u32)(oend - op) < lit + lit / 255 + len / 255 + 8)
				return 0;
			*op++ = (u8)((lit < 15 ? lit : 15) << 4 | (len < 15 ? len : 15));
			if (lit >= 15)
				op = put_length(op, lit - 15);
			copy16(op, anchor, lit);
			op += lit;
			w16(op, (u32)(ip - m));
			op += 2;
			if (len >= 15)
				op = put_length(op, len - 15);
			ip += MIN_MATCH + len;
			anchor = ip;
			if (ip > last)
				break;
			table[slot(ip - 2)] = (u16)(ip - 2 - src);
		}
	}
tail:
	lit = (u32)(end - anchor);
	if ((u32)(oend - op) < lit + lit / 255 + 2)
		return 0;
	*op++ = (u8)((lit < 15 ? lit : 15) << 4);
	if (lit >= 15)
		op = put_length(op, lit - 15);
	copy16(op, anchor, lit);
	return (u32)(op + lit - dst);
}

/*
 * Decompress clen bytes into exactly n bytes. The result is 1, or 0 for
 * input that is not correct. No input makes it write after dst + n + 32.
 */
u32 EXPORT(decompress)(const u8 *src, u32 clen, u8 *dst, u32 n)
{
	const u8 *ip = src, *iend = src + clen;
	u8 *op = dst, *oend = dst + n;

	while (ip < iend) {
		u32 token = *ip++, len = token >> 4, off, b;
		const u8 *m;

		if (len == 15) {
			do {
				if (ip >= iend)
					return 0;
				b = *ip++;
				len += b;
			} while (b == 255);
		}
		if (len > (u32)(iend - ip) || len > (u32)(oend - op))
			return 0;
		copy16(op, ip, len);
		op += len;
		ip += len;
		if (ip == iend)
			return op == oend;
		if (iend - ip < 2)
			return 0;
		off = ip[0] | (u32)ip[1] << 8;
		ip += 2;
		if (!off || off > (u32)(op - dst))
			return 0;
		len = token & 15;
		if (len == 15) {
			do {
				if (ip >= iend)
					return 0;
				b = *ip++;
				len += b;
			} while (b == 255);
		}
		len += MIN_MATCH;
		if (len > (u32)(oend - op))
			return 0;
		m = op - off;
		if (off >= 16) {
			copy16(op, m, len);
			op += len;
		} else {
			u8 *e = op + len;

			/* A short distance repeats a pattern. Make it 8 bytes or more. */
			while (off < 8 && op < e) {
				u32 k = off < (u32)(e - op) ? off : (u32)(e - op), i;

				for (i = 0; i < k; i++)
					op[i] = m[i];
				op += k;
				off += k;
			}
			while (op < e) {
				__builtin_memcpy(op, op - off, 8);
				op += 8;
			}
			op = e;
		}
	}
	return 0;
}

#define P1 0x9E3779B1u
#define P2 0x85EBCA77u
#define P3 0xC2B2AE3Du
#define P4 0x27D4EB2Fu
#define P5 0x165667B1u
#define ROTL(x, r) ((x) << (r) | (x) >> (32 - (r)))

u32 EXPORT(xxh32)(const u8 *p, u32 n, u32 seed)
{
	const u8 *end = p + n;
	u32 h;

	if (n >= 16) {
		u32 a = seed + P1 + P2, b = seed + P2, c = seed, d = seed - P1;

		do {
			a = ROTL(a + r32(p) * P2, 13) * P1;
			b = ROTL(b + r32(p + 4) * P2, 13) * P1;
			c = ROTL(c + r32(p + 8) * P2, 13) * P1;
			d = ROTL(d + r32(p + 12) * P2, 13) * P1;
			p += 16;
		} while (p + 16 <= end);
		h = ROTL(a, 1) + ROTL(b, 7) + ROTL(c, 12) + ROTL(d, 18);
	} else {
		h = seed + P5;
	}
	h += n;
	for (; p + 4 <= end; p += 4)
		h = ROTL(h + r32(p) * P3, 17) * P4;
	for (; p < end; p++)
		h = ROTL(h + *p * P5, 11) * P1;
	h = (h ^ h >> 15) * P2;
	h = (h ^ h >> 13) * P3;
	return h ^ h >> 16;
}

/* A bit for each block of 4096 bytes that is all zero (at most 16 blocks). */
u32 EXPORT(zeros)(const u8 *p, u32 blocks)
{
	u32 mask = 0, i, j;

	for (i = 0; i < blocks; i++, p += 4096) {
		if (r64(p))
			continue;
		for (j = 0; j < 4096; j += 64) {
			v128_t v = wasm_v128_or(
				wasm_v128_or(wasm_v128_load(p + j), wasm_v128_load(p + j + 16)),
				wasm_v128_or(wasm_v128_load(p + j + 32), wasm_v128_load(p + j + 48)));
			if (wasm_v128_any_true(v))
				break;
		}
		if (j == 4096)
			mask |= 1u << i;
	}
	return mask;
}
