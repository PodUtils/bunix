# aot/: guest code that is translated before it runs

The guest programs are arm64 code. The emulator `kwemu` in the kernel runs
them: it interprets, and it compiles hot blocks to small wasm modules (JIT).
This part translates whole functions with LLVM on the build machine. The
result is a **pack**: one wasm file of a few MB. The page loads it after the
start, and `kwemu` uses it for each code page that has the same bytes.

* A pack is found by a 128-bit hash of each 4 KiB code page, not by a file or
  an address. Another version of a program runs in the other tiers.
* The code runs under the page tables of the kernel. All memory accesses go
  through the TLB of `kwemu`.
* Nothing waits for a pack, and nothing is wrong without it.
* Each system image needs its own pack. Debian and Ubuntu have no code page
  in common.

## Make a pack

You need Python 3, LLVM 22 (`clang`, `llc`, `opt`, `llvm-link`, `wasm-ld`),
Node 24, `fsck.erofs` 1.9, and a checkout of the kernel with packs.

```sh
export UNKERNEL=DIR LLVM=DIR/bin

# the pack of an image: records a boot and jobs, translates, and checks
aot/make.sh --name web-arm64-base --image IMAGE.erofs --kernel unkernel.wasm OUT

# the pack of one program, from profiles that exist, beside the base pack
aot/make.sh --name firefox --use --image IMAGE.erofs --kernel unkernel.wasm \
    --profile start1.json --profile start2.json --words 100000 \
    --with OUT/web-arm64-base-HASH.wasm --jobs jobs.tsv OUT2

# only the translator
python3 aot/aot.py --profile boot.json:10 --profile jobs.json --words 50000 -o DIR ELF...
```

With boot checks enabled, exit code 0 of `make.sh` means: the kernel takes the pack, the machine boots
with it, the pack ran, each job gave the same output with and without it, and
each translated file has a package. OUT has all that a release needs, also
the list of the source packages. `files.txt` lists the image paths that
contributed code to the final pack. Read `omitted.jsonl` for exclusions.
Each row names an image file and a reason. For a selected file, an omitted
function has its start address and name. A stack exclusion also lists the
affected regions. A new kernel with the same id (`abi.txt`)
needs no new pack. An image with the same versions of its packages neither.

A profile has the number of instructions of each basic block. A machine with
`packs: { record: true }` makes one (`test/boot.mjs --record`), or `run.mjs
--profile` for one static program. `covered.py` lists the files that a
profile needs.

The size decides the memory: 50,000 guest instructions are 4.3 MB of wasm,
0.9 MB with brotli, and 12 MiB of memory of the browser. More than 100,000
gain nothing for a shell. A pack for one large program (a compiler, a
browser) is an **offer**: the page gives its `marks`, and the pack loads when the
guest runs one of these pages.

## Check a Python pack

Use the Python executable and its package records from the image under test.
Set `PYROOT` to a directory with just that executable at its image path and
the matching package database. This keeps boot libraries out of the pack.
The workload starts five interpreters, then checks a dictionary calculation.

```sh
node aot/test/boot.mjs --src "$UNKERNEL" --bundle "$KERNEL" --image "$IMAGE" \
    --variants interp --jobs aot/test/python.tsv --record python.json
aot/make.sh --name python --use --root "$PYROOT" --kernel "$KERNEL" \
    --image "$IMAGE" --profile python.json --words 10000 --with "$BASE_PACK" \
    --jobs aot/test/python.tsv python-pack
(cd python-pack && sha256sum -c SHA256SUMS)
```

Read the `new` row in `check.json` for the instructions executed by the
Python pack alone. The combined row counts both packs. For
`--use`, the boot check gives the SDK the ABI, page marks and URL from
the pack manifest. The SDK requests the module when the guest executes a
marked page. The check requires a completed load of that URL. Use
`--host chromium` to exercise the browser's fetch and compile path.

## Load a pack

```js
const vm = await createKernel(options);
WebAssembly.compileStreaming(fetch(url))
  .then((pack) => vm.addPacks([pack]))
  .catch((error) => options.log?.(String(error)));
```

`stats().packs` has `active`, `insns` and `errors`. A pack for another kernel is
left out with the code `abi`. The ABI text of a pack names the layout of the
state of `kwemu`, its helpers and its rules for calls. A kernel has the same
text in it.

## Files

| File | Contents |
|---|---|
| `aot.py`, `system.sh`, `sdk.sh`, `about.mjs`, `covered.py` | The commands above |
| `a64aot/` | The translator: `elf`, `cfg` (functions and blocks), `dec` (decoder), `region` (loops with entries inside), `flow` (registers and flags), `win` and `walk` (shared TLB checks), `fn`, `calls`, `ints`, `mem`, `vec` (LLVM code), `module` and `wasm` (tools, index), `hint` (branch hints) |
| `rt.c`, `rt-inline.c`, `rt.h` | The runtime in each pack: entry, polls, slow accesses, code that no pack has |
| `with-packs.mjs` | `createKernel()` with packs, for `sdk.sh` |
| `run.mjs`, `harness.mjs`, `browser.mjs` | Run a static program in the test harness of `kwemu`, in Node or in a browser |
| `test/` | See below |

`kwemu` itself has its side in `src/emu/pack.zig` and `js/core/pack.ts`. These
are patches in podos (`bunix-kernel-packs`), under the licence of `kwemu`.

## Rules that a change must keep

1. An access reaches only the page that the TLB gives, or it leaves before
   the instruction has an effect. A guest can have each 64-bit value in a
   register, so no address can mean "empty".
2. At each exit, call and helper all guest registers are in memory.
3. The budget is exact, and an interrupt waits for at most one loop turn or
   64 instructions.
4. While translated code is on the stack, nothing makes a code page invalid.
5. A pack has no data and no stack. The builder leaves out a function that
   needs one, and says so.

## Tests

`scripts/aot-test.sh quick` makes all that the tests need and runs them; CI runs
it on each change, and 600 new random programs each night. They compare with
the reference interpreter of `kwemu`. `HARNESS` is `kwemu-harness-jit.wasm` of a
build with `-Dkwemu-pack` and `test/harness.patch`.

| Command | What it does |
|---|---|
| `test/fuzz.py -j 4 --runs 3 HARNESS DIR 1 100` | Random programs in lockstep: slices of any length, interrupts, pages that move, vanish or change, packs that a random profile cut |
| `test/cases.py HARNESS DIR` | Small programs for faults of the past |
| `test/points.sh` | Stops and interrupts at each point of a program |
| `test/qemu.py HARNESS DIR` | Single words against QEMU, the interpreter and a pack built for the harness ABI |
| `node test/abi.mjs` | Packs that do not fit, that come late, two packs |
| `test/decode.py` | The decoder against LLVM's disassembler |

The QEMU check requires retired pack instructions in each batch. It reports
matching cases, differences and illegal words for each instruction class.
It lists decoder operations in the matching test words and those absent
from that sample. A batch can run some words through emulator helpers.

## Licence

0BSD. A pack is a translation of the programs in it, so each part of it keeps
the licence of its program. Give the list of the files with each pack that you
publish.

The default target is the single-CPU kernel in the current image set (pack
interface 1). Use `aot.py --abi 2` for a kernel with the cold execution
helper. The kernel and the pack must report the same interface.

Use `aot.py --smp` for the experimental 32-bit shared-memory build of
interface 1. The quick job checks private and shared memory with the
same guest. See [the two-CPU guest test](../docs/packs.md#test-release-and-acquire-on-two-cpus)
for the execution check and its limits.

To run the quick tests with installed inputs, set `LLVM` to the LLVM bin
directory, `UNKERNEL` to its matching SDK and `AOT_HARNESS` to the absolute
path of the lockstep harness. Run `sh scripts/aot-test.sh quick`.

The final Wasm check rejects functions that use the stack pointer. It also
runs with `--no-hints`. For a sampled build of a large SIMD library, run
`python3 aot/test/simd_sample.py libxul.so OUT --seed 1 --words 300000`
from the repository root. The sample reports each region that needs a stack.
A sample build measures translation coverage. Use recorded profiles for
an application pack.
