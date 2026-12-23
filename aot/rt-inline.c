// SPDX-License-Identifier: 0BSD
// Runtime functions that the optimizer can put into translated functions.
// Each part of a pack gets a copy; the linker keeps one.
#include "rt.h"

u64 pk_pack(u32 kind, u64 a, u64 b) {
  u32 sh = kind & 1 ? 32 : 0;
  if (kind == 7) return a;
  a <<= sh;
  b <<= sh;
  u64 r = kind <= 2 ? a - b : kind <= 4 ? a + b : a, f = 0;
  if (r >> 63) f |= 1u << 31;
  if (!r) f |= 1u << 30;
  if (kind <= 2) {
    if (a >= b) f |= 1u << 29;
    if (((a ^ b) & (a ^ r)) >> 63) f |= 1u << 28;
  } else if (kind <= 4) {
    if (r < a) f |= 1u << 29;
    if (((a ^ r) & (b ^ r)) >> 63) f |= 1u << 28;
  }
  return f;
}

// High half of the unsigned product. The empty asm hides the pattern from
// LLVM, which would make a 128-bit product and call a library for it.
u64 pk_mulh(u64 a, u64 b) {
  u64 al = (u32)a, ah = a >> 32, bl = (u32)b, bh = b >> 32;
  u64 m = ah * bl + (al * bl >> 32);
  __asm__("" : "+r"(m));
  u64 l = al * bh + (u32)m;
  return ah * bh + (m >> 32) + (l >> 32);
}

// Go to pc: BR, BLR, a page that was not valid, code that is not in this pack.
// Translated code looks at the depth only at the start of a function, but a
// call can go to any word.
struct ret pk_go(struct pk *k, u8 *x, u64 pc, i32 n, u32 e) {
  struct xfer *s = at(k, pc);
  if (UNLIKELY(e >> 16 > ABI_DEPTH)) return (struct ret){pc, n};
  if (UNLIKELY(s->pc != pc) && (pc >> 56 || !FIND(0, k->cpu, pc, 0))) __attribute__((musttail)) return pk_cold(k, x, pc, n, e);
  *(u64 *)(x + 256) = pc;       // the entry of a hub reads it
  __attribute__((musttail)) return ((fn)s->fnum)(k, x, s->base1 - 1, n, e | s->entry);
}
