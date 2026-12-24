// SPDX-License-Identifier: 0BSD
// Runtime of a pack: entry from kwemu, dispatch, and the slow ways of
// translated code. Linked into each pack. The layout of the state is that of
// kwemu's src/emu/pack.zig; a64aot/abi.py has the same numbers.
#include "rt.h"

// Make regs.nzcv current and return it.
COLD u32 pk_flags(struct pk *k, u8 *x) {
  if (k->fk) *(u32 *)(x + 264) = pk_pack(k->fk, k->fa, k->fb);
  k->fk = 0;
  return *(u32 *)(x + 264);
}

// Take words for the next quantum.
static inline i32 take(struct pk *k, i32 n, i32 need) {
  i64 all = (i64)k->reserve + n;
  i32 q = need > QUANTUM ? need : QUANTUM;
  i32 got = all < q ? (i32)all : q;
  k->reserve = all - got;
  return got;
}

// n is too low for the way to the next check: poll for an interrupt and take
// words from the budget. Returns the new n, or -1 to leave with n as it was.
COLD i32 pk_poll(struct pk *k, i32 n, i32 need) {
#ifdef PK_TEST
  // The harness wants an interrupt at the poll with this number.
  volatile u32 *q = (u32 *)(u32)k->irqp;
  if (q[1] && !--q[1]) q[0] = 1;
#endif
  if (*(volatile u32 *)(u32)k->irqp) {
    k->code = IRQ;
    return -1;
  }
  if ((i64)k->reserve + n < need) {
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

// The parameter tag of the slow ways has no use here; see mem.py, probe.

// Host - guest address for (req & 0xffff) bytes at va, or 0. Pages that
// follow each other in guest and host memory count as one.
COLD u32 pk_win(struct pk *k, u64 va, u32 req, u64 tag) {
  int write = req >> 16;
  u64 last = va + (req & 0xffff) - 1;
  if (!filled(k, va, write)) return 0;
  u32 h = (u32)slot(k, va, write)->add;
  if (va >> 12 == last >> 12) return h;
  if (last < va || !filled(k, last, write) || (u32)slot(k, last, write)->add != h) return 0;
  return h;
}

// Host address of n readable bytes that are the guest's at va, or 0.
COLD u32 pk_ld(struct pk *k, u64 va, u32 n, u64 tag) {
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
COLD int pk_st(struct pk *k, u64 va, u32 n, u64 a, u64 b, u64 tag) {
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
COLD int pk_st32(struct pk *k, u64 va, u64 a, u64 b, u64 c, u64 d, u64 tag) {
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

// Code that is not translated, or that cannot be entered now. kwemu runs it
// here a few blocks at a time, so that a rare branch or a small function does
// not cost the guest calls on the wasm stack. A guest call from it is a wasm
// call, and its RET is a return, as in translated code.
COLD struct ret pk_cold(struct pk *k, u8 *x, u64 pc, i32 n, u32 e) {
#if ABI_VERSION == 1
  // This kernel resumes untranslated code after the pack returns.
  return (struct ret){pc, n};
#else
  // More turns are a loop: kwemu's own tiers can compile it.
  for (u32 turn = 0; turn < 16 && !(pc >> 56) && e >> 16 <= ABI_DEPTH; turn++) {
    if (n < BLOCK) {
      i32 m = pk_poll(k, n, BLOCK);
      if (m < 0) {
        *(u64 *)(x + 256) = pc;
        return (struct ret){1, n};
      }
      n = m;
    }
    if (k->fk) pk_flags(k, x);
    u64 r = RUN((u32)x, k->cpu, pc, (u32)n);
    n -= (i32)(r >> 8);
    pc = *(u64 *)(x + 256);
    u32 how = r & 255;
    if (how == 0) {
      k->code = INTERP;
      return (struct ret){1, n};
    }
    if (how == 3) return (struct ret){pc, n};
    if (how == 2) {
      u64 to = *(u64 *)(x + 240);
      struct ret c = pk_go(k, x, pc, n - DEBT, (e & ~0xffffu) + 0x10000);
      n = c.n + DEBT;
      // After an exit the pc is no address, whatever the guest has in x30.
      if (k->code || c.pc != to) return (struct ret){c.pc, n};
      pc = to;
    }
    struct xfer *s = at(k, pc);
    if (s->pc == pc || FIND(0, k->cpu, pc, 0)) {
      *(u64 *)(x + 256) = pc;
      __attribute__((musttail)) return ((fn)s->fnum)(k, x, s->base1 - 1, n, (e & ~0xffffu) | s->entry);
    }
  }
  *(u64 *)(x + 256) = pc;
  k->code = PC;
  return (struct ret){1, n};
#endif
}

// kwemu's entry: up to `left` words from pc on. Returns left << 8 | exit code.
__attribute__((export_name("enter"), visibility("default"))) u64 pk_enter(u64 x_, u64 k_, u64 pc, u64 left) {
  struct pk *k = (struct pk *)(u32)k_;
  u8 *x = (u8 *)(u32)x_;
  // The SMP kernel checks the code epoch when a pack returns.
  u64 outside = PK_SMP && left > BLOCK ? left - BLOCK : 0;
  k->reserve = left - outside;
  i32 n = take(k, 0, 0);
  for (u32 cold = 0;;) {
    // After an exit the functions that were on the stack go on behind their
    // calls, where a pack mostly has no entry: pk_cold runs to the next one.
    struct xfer *s = at(k, pc);
    struct ret r;
    if (s->pc == pc || FIND(0, k->cpu, pc, 0)) {
      *(u64 *)(x + 256) = pc;   // the entry of a hub reads it
      r = ((fn)s->fnum)(k, x, s->base1 - 1, n, s->entry);
    } else if (ABI_VERSION == 2 && cold++ < 32) {
      r = pk_cold(k, x, pc, n, 0);
    } else {
      // A loop of small functions that no pack has: the other tiers.
      *(u64 *)(x + 256) = pc;
      return (outside + k->reserve + (u64)(i64)n) << 8 | PC;
    }
    n = r.n;
    u32 code = k->code;
    if (code) {
      k->code = 0;
      return (outside + k->reserve + (u64)(i64)n) << 8 | code;
    }
    pc = untag(r.pc);
  }
}
