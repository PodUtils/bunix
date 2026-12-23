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
  u32 exits[6]; u64 cold[2];
  u64 valid[ABI_MAX_PAGES];
  struct xfer xfer[ABI_XFER_N];
  u8 rest[ABI_TLB_R - ABI_XFER - 32 * ABI_XFER_N];
  struct tlb r[16384], w[16384];
};
enum { PC = 1, INTERP, SYSCALL, IRQ, BUDGET };
// a64aot/abi.py has these numbers too, and gives them to the compiler.
#define SAME(what, n) _Static_assert((what) == (n), #n)
#define AT(field, n) SAME(__builtin_offsetof(struct pk, field), n)
AT(code, ABI_CODE);
AT(reserve, ABI_RESERVE);
AT(fk, ABI_FK);
AT(fa, ABI_FA);
AT(fb, ABI_FB);
AT(irqp, ABI_IRQP);
AT(cpu, ABI_CPU);
AT(valid, ABI_VALID);
AT(xfer, ABI_XFER);
AT(r, ABI_TLB_R);
AT(w, ABI_TLB_W);
SAME(sizeof ((struct pk *)0)->xfer, 32 * ABI_XFER_N);
SAME(sizeof ((struct pk *)0)->r, 16 * ABI_TLB_N);
SAME(PC, ABI_EXIT_PC);
SAME(INTERP, ABI_EXIT_INTERP);
SAME(SYSCALL, ABI_EXIT_SYSCALL);
SAME(IRQ, ABI_EXIT_IRQ);
SAME(BUDGET, ABI_EXIT_BUDGET);
SAME(248, ABI_SP);
SAME(256, ABI_PC);
SAME(264, ABI_NZCV);
// QUANTUM: words between two polls. After a call returns, up to DEBT words go
// without a poll (region.py). The caller keeps them back: it calls with
// n - DEBT and adds DEBT again after the call. BLOCK: the longest block of kwemu.
#ifdef PK_TEST
enum { QUANTUM = 1, DEBT = 64, BLOCK = 64 };    // each poll takes words from the budget
#else
enum { QUANTUM = 2000, DEBT = 64, BLOCK = 64 };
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
#define RUN ((helper)5)
// A translated function, see a64aot/fn.py.
struct ret { u64 pc; i32 n; };
typedef struct ret (*fn)(struct pk *, u8 *, u64, i32, u32);

u64 pk_pack(u32 kind, u64 a, u64 b);
struct ret pk_go(struct pk *k, u8 *x, u64 pc, i32 n, u32 e);
struct ret pk_cold(struct pk *k, u8 *x, u64 pc, i32 n, u32 e);

static inline u64 untag(u64 pc) { return pc >> 55 & 1 ? pc : pc & 0x00ffffffffffffffull; }
static inline struct xfer *at(struct pk *k, u64 pc) { return &k->xfer[((u32)(pc >> 2) ^ (u32)(pc >> 13)) & (ABI_XFER_N - 1)]; }

