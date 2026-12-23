// SPDX-License-Identifier: 0BSD
// Runtime of a pack: entry from kwemu, dispatch, and the slow ways of
// translated code. Linked into each pack. The layout of the state is that of
// kwemu's src/emu/pack.zig; a64aot/abi.py has the same numbers.
typedef unsigned int u32;
typedef int i32;
typedef unsigned long long u64;
typedef unsigned char u8;
typedef unsigned short __attribute__((aligned(1))) ua16;
typedef u32 __attribute__((aligned(1))) ua32;
typedef u64 __attribute__((aligned(1))) ua64;

struct xfer { u64 pc, base1; u32 fnum, entry; u64 pad; };
struct tlb { u64 tag, add; };
struct pk {
  i32 n; u32 code; u64 reserve;
  u32 fk, on; u64 fa, fb, irqp, cpu, count[4];
  u32 exits[6]; u64 pad[2];
  u64 valid[8192];
  struct xfer xfer[2048];
  u8 rest[0x40000 - 128 - 8 * 8192 - 32 * 2048];
  struct tlb r[16384], w[16384];
};
_Static_assert(__builtin_offsetof(struct pk, valid) == 128, "valid");
_Static_assert(__builtin_offsetof(struct pk, r) == 0x40000, "r");
enum { PC = 1, INTERP, SYSCALL, IRQ, BUDGET };
enum { QUANTUM = 2000 };

#define COLD __attribute__((noinline, cold))
#define PURE __attribute__((const))
#define UNLIKELY(c) __builtin_expect(!!(c), 0)

// Functions of kwemu, in the first slots of the packs' table.
typedef u64 (*helper)(u64, u64, u64, u64);
#define FILL ((helper)1)
#define FIND ((helper)2)
#define GENERIC ((helper)3)
#define FP ((helper)4)
typedef u64 (*fn)(struct pk *, u8 *, u64, i32, u32);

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

// Make regs.nzcv current and return it.
COLD u32 pk_flags(struct pk *k, u8 *x) {
  if (k->fk) *(u32 *)(x + 264) = pk_pack(k->fk, k->fa, k->fb);
  k->fk = 0;
  return *(u32 *)(x + 264);
}

static inline int take(struct pk *k, i32 n, i32 need) {
  u64 all = k->reserve + (u64)(n > 0 ? n : 0);
  i32 q = need > QUANTUM ? need : QUANTUM;
  i32 got = all < (u64)q ? (i32)all : q;
  k->reserve = all - got;
  return got;
}

// n is too low for the way to the next check: poll for an interrupt and take
// words from the budget. Returns the new n, or -1 to leave with n as it was.
COLD i32 pk_poll(struct pk *k, i32 n, i32 need) {
  if (*(volatile u32 *)(u32)k->irqp) {
    k->code = IRQ;
    return -1;
  }
  if (k->reserve + (u64)n < (u64)need) {
    k->code = BUDGET;
    return -1;
  }
  return take(k, n, need);
}

static inline struct tlb *slot(struct pk *k, u64 va, int write) {
  return &(write ? k->w : k->r)[va >> 12 & 16383];
}
static int filled(struct pk *k, u64 va, int write) {
  struct tlb *t = slot(k, va, write);
  return t->tag == va >> 12 || FILL(0, k->cpu, va, write ? 0x10000 : 0);
}

// Host - guest address for (req & 0xffff) bytes at va, or 0. Pages that
// follow each other in guest and host memory count as one.
COLD u32 pk_win(struct pk *k, u64 va, u32 req) {
  int write = req >> 16;
  u64 last = va + (req & 0xffff) - 1;
  if (!filled(k, va, write)) return 0;
  u32 h = (u32)slot(k, va, write)->add;
  if (va >> 12 == last >> 12) return h;
  if (last < va || !filled(k, last, write) || (u32)slot(k, last, write)->add != h) return 0;
  return h;
}

// Host address of n readable bytes that are the guest's at va, or 0.
COLD u32 pk_ld(struct pk *k, u64 va, u32 n) {
  u64 last = va + n - 1;
  if (!filled(k, va, 0)) return 0;
  u32 h = (u32)va + (u32)slot(k, va, 0)->add;
  if (va >> 12 == last >> 12) return h;
  if (last < va || !filled(k, last, 0)) return 0;
  u32 h2 = (u32)last + (u32)slot(k, last, 0)->add - (n - 1);
  if (h == h2) return h;
  // Join the two parts in the state (its unused end).
  u8 *out = k->rest + sizeof k->rest - 32;
  u32 first = 4096 - ((u32)va & 4095);
  for (u32 i = 0; i < n; i++) ((volatile u8 *)out)[i] = *(u8 *)((i < first ? h : h2) + i);
  return (u32)out;
}

COLD static int put(struct pk *k, u64 va, u32 n, const u64 *v) {
  u64 last = va + n - 1;
  if (last < va || !filled(k, va, 1) || !filled(k, last, 1)) return 0;
  u32 h = (u32)va + (u32)slot(k, va, 1)->add;
  u32 h2 = (u32)last + (u32)slot(k, last, 1)->add - (n - 1);
  u32 first = 4096 - ((u32)va & 4095);
  for (u32 i = 0; i < n; i++) *(volatile u8 *)((i < first ? h : h2) + i) = (u8)(v[i >> 3] >> (i & 7) * 8);
  return 1;
}
COLD int pk_st(struct pk *k, u64 va, u32 n, u64 a, u64 b) {
  u64 last = va + n - 1;
  if (va >> 12 == last >> 12) {
    if (!filled(k, va, 1)) return 0;
    u8 *p = (u8 *)((u32)va + (u32)slot(k, va, 1)->add);
    if (n == 1) *p = a;
    else if (n == 2) *(ua16 *)p = a;
    else if (n == 4) *(ua32 *)p = a;
    else *(ua64 *)p = a;
    if (n == 16) *(ua64 *)(p + 8) = b;
    return 1;
  }
  u64 *v = (u64 *)(k->rest + sizeof k->rest - 32);
  v[0] = a;
  v[1] = b;
  return put(k, va, n, v);
}
COLD int pk_st32(struct pk *k, u64 va, u64 a, u64 b, u64 c, u64 d) {
  u64 *v = (u64 *)(k->rest + sizeof k->rest - 32);
  v[0] = a;
  v[1] = b;
  v[2] = c;
  v[3] = d;
  return put(k, va, 32, v);
}

// Run one word in the emulator: 0 done, 1 not executed, 2 done and leave.
__attribute__((noinline)) int pk_gen(struct pk *k, u8 *x, u32 raw, u64 pc) {
  return (int)GENERIC((u32)x, k->cpu, raw, pc);
}
__attribute__((noinline)) int pk_genv(struct pk *k, u8 *x, u32 raw, u64 pc) {
  return (int)FP((u32)x, k->cpu, raw, pc);
}

static inline u64 untag(u64 pc) { return pc >> 55 & 1 ? pc : pc & 0x00ffffffffffffffull; }
static inline struct xfer *at(struct pk *k, u64 pc) { return &k->xfer[((u32)(pc >> 2) ^ (u32)(pc >> 13)) & 2047]; }

// Go to translated code at pc (BR, BLR, a call to code that is not in this
// pack), or return pc for pk_enter.
u64 pk_go(struct pk *k, u8 *x, u64 pc, i32 n, u32 e) {
  struct xfer *s = at(k, pc);
  if (UNLIKELY(s->pc != pc)) {
    k->n = n;
    if (pc >> 56 || !FIND(0, k->cpu, pc, 0)) return pc;
  }
  __attribute__((musttail)) return ((fn)s->fnum)(k, x, s->base1 - 1, n, e | s->entry);
}

// kwemu's entry: up to `left` words from pc on. Returns left << 8 | exit code.
__attribute__((export_name("enter"))) u64 pk_enter(u64 x_, u64 k_, u64 pc, u64 left) {
  struct pk *k = (struct pk *)(u32)k_;
  u8 *x = (u8 *)(u32)x_;
  k->reserve = left;
  i32 n = take(k, 0, 0);
  u32 code;
  for (;;) {
    struct xfer *s = at(k, pc);
    if (s->pc != pc && !FIND(0, k->cpu, pc, 0)) {
      code = PC;
      break;
    }
    u64 r = ((fn)s->fnum)(k, x, s->base1 - 1, n, s->entry);
    n = k->n;
    code = k->code;
    if (code) {
      k->code = 0;
      return (k->reserve + (u64)n) << 8 | code;
    }
    pc = untag(r);
  }
  *(u64 *)(x + 256) = pc;
  return (k->reserve + (u64)n) << 8 | code;
}
