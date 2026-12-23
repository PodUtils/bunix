// SPDX-License-Identifier: 0BSD
// State and helpers that both parts of the runtime use (rt.c, rt-inline.c).
typedef unsigned int u32;
typedef int i32;
typedef unsigned long long u64;
typedef long long i64;
typedef unsigned char u8;
typedef unsigned short __attribute__((aligned(1))) ua16;
typedef u32 __attribute__((aligned(1))) ua32;
typedef u64 __attribute__((aligned(1))) ua64;

struct xfer { u64 pc, base1; u32 fnum, entry; u64 pad; };
struct tlb { u64 tag, add; };
struct pk {
  i32 spare; u32 code; u64 reserve;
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
// QUANTUM: words between two polls. After a call returns, up to DEBT words go
// without a poll (region.py). The caller keeps them back: it calls with
// n - DEBT and adds DEBT again after the call.
#ifdef PK_TEST
enum { QUANTUM = 1, DEBT = 64 };    // each poll takes words from the budget
#else
enum { QUANTUM = 2000, DEBT = 64 };
#endif

#define COLD __attribute__((noinline, cold))
#define PURE __attribute__((const))
#define UNLIKELY(c) __builtin_expect(!!(c), 0)

// Functions of kwemu, in the first slots of the packs' table.
typedef u64 (*helper)(u64, u64, u64, u64);
#define FILL ((helper)1)
#define FIND ((helper)2)
#define GENERIC ((helper)3)
#define FP ((helper)4)
// A translated function, see a64aot/fn.py.
struct ret { u64 pc; i32 n; };
typedef struct ret (*fn)(struct pk *, u8 *, u64, i32, u32);

u64 pk_pack(u32 kind, u64 a, u64 b);
struct ret pk_go(struct pk *k, u8 *x, u64 pc, i32 n, u32 e);

static inline u64 untag(u64 pc) { return pc >> 55 & 1 ? pc : pc & 0x00ffffffffffffffull; }
static inline struct xfer *at(struct pk *k, u64 pc) { return &k->xfer[((u32)(pc >> 2) ^ (u32)(pc >> 13)) & 2047]; }

