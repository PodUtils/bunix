# bench/: the benchmark of a Linux in a browser tab

This harness measures Linux systems that run in a Chromium tab, and compares
them with the same distribution on the host. Each speed, memory and disk claim
of the project comes from here.

## Rules that make the numbers honest

* Each target runs the same commands on the same inputs. The harness compares
  the hash of each output with the native output. A false output never enters
  the statistics.
* Times come from `performance.now()` of the page or from the monotonic clock
  of the host. The clock of the guest is never read.
* Chromium runs with a persistent profile on a real disk. The storage of an
  incognito context is in memory.
* The protocol client attaches to the page only, not to the workers. The guest
  runs in a worker, and CPU throttling of DevTools does not slow a worker, so
  the harness never uses it.
* Memory is the PSS of all browser processes with their swap, minus the same
  browser on `about:blank`. RSS counts shared pages many times.
* One run is one new boot. The targets run in the order A B B A. A sample with
  more than 1% steal time is discarded, and a new run replaces it.
* A difference is reported only when three conditions hold: the 95% interval of
  the ratio does not contain 1, the exact rank test gives p < 0.05, and the
  change is larger than the noise of A against A.

## Set up

You need Linux with control groups version 2, `sudo` without a password,
Node 24, Python 3 and Chromium. Linux 6.7 or later is necessary for the target
`qemu`.

```sh
export BENCH_WORK=/a/directory/on/a/real/disk    # default: .work/web-bench
export PLAYWRIGHT_BROWSERS_PATH=/path            # or BENCH_CHROME=/path/chrome
export BENCH_LOCK=/path/bench.lock               # one lock for all on this host
tools/setup.sh alpine                            # also: alpinecc, debian
```

`setup.sh` builds the test programs for x86-64 and arm64 with one compiler and
one set of flags, and makes one tools disk and the native roots.
`tools/pins.sha256` pins the downloads. The packages of Alpine come from its
signed index; the hash of the tools disk is in each result.

## Run

```sh
node selftest.mjs unit                  # the harness itself, some seconds
node selftest.mjs slowdisk              # the clean-up of the slow disk
node selftest.mjs live unkernel-alpine  # A against A, and a planted 20%
node run.mjs --targets native-alpine,qemu-alpine,unkernel-alpine --profile P0C
node report.mjs DIR... --noise $BENCH_WORK/noise-unkernel-alpine-P0C.json
```

The first target is the base of the ratios. `node run.mjs --help` lists the
options. Each run writes one JSON file, with the versions, flags, commits,
hashes, load and steal time. The exit code is 2 when an output is false or a run
fails.

| Profile | Limits |
| --- | --- |
| P0 | none |
| P0C | 2 CPUs. Use it on a shared host. |
| P1 | 2 CPUs, 2 GiB, swap 4 GiB, disk and swap with 8 ms for each request |
| P2 | 2 CPUs, 1 GiB, no swap, the same disk |

P1 and P2 imitate the cores, the memory and the disk latency of a weak laptop.
They do not imitate an old core: report ratios, not absolute times. The group
of a profile with 2 CPUs is in the slice `podosbench.slice`, which has 100 times
the CPU weight of the other slices. Another program on these CPUs gets only the
time that is left. It still shares the caches, and the second thread of each
core. The end of the session removes the slice.

`run.mjs` starts `slowdisk.sh run` for P1 and P2. That script removes its
devices after an error or a signal. After `kill -9`, run `slowdisk.sh down`.

## Checks

| Name | Samples | Value |
| --- | --- | --- |
| `boot` | `boot-first-visit`, `boot-second-visit` | navigation to the answer of `echo ok-$((6*7))`, with an empty profile, then with the same profile and a cold page cache |
| `memory`, `used` | `memory-prompt`, `memory-used` | MiB above the blank browser, at the prompt and after the checks |
| `release` | `memory-kept` | of 128 MiB written to `/tmp` and removed, the part that the host did not get back |
| `idle` | `idle-cpu` | CPU use at the prompt in 30 s, above the blank browser |
| `python` | `python-first`, `python-later` | import of `json`, `ssl`, `asyncio`: the first run after a boot, and the third |
| `syscalls` | `command`, `sys-*` | one empty program; the cost of one operation, without the start of the program |
| `storm` | `storm` | 200 `sh -c`, the workload of podvm |
| `coremark` | `coremark` | 12000 iterations; the CRC values are checked |
| `shell` | `shell-loop`, `sort`, `sha256sum`, `gzip`, `fs-walk` | programs of the distribution, inputs in the page cache |
| `sqlite` | `sqlite` | `speedtest1 --size 10 --verify` on the root disk |
| `files` | `file-*` | 64 MiB write with fsync, 64 MiB cold read, 4 KiB cold random reads, 4 KiB writes with `fdatasync`, small files |
| `cc` | `cc3`, `build17` | the C builds of podvm (experiments 504 and 516), with its sources. Long. Not in the default set. It needs `alpinecc`. |

`checks/stubs.mjs` describes two checks that other work packages own: the boot of
systemd, and durability.

A sync write is fast when the guest does not send the flush to the disk. On P1,
the sample has `flushesPerSync`: the flushes that arrived at the device for each
`fdatasync`. A value below 1 means that the guest loses synced data at a power
cut.

## Targets

`targets/index.mjs` has the names, the options and the interface. A target needs
only `boot()`, `exec()` and `stats()`. `targets/own.mjs` says how to measure our
own runtime: put its SDK in `$BENCH_WORK/dist/own`, and use the name
`own-alpine`.

All that depends on the operating system is behind `lib/system.mjs`.
`lib/linux.mjs` is complete. `lib/windows.mjs` is not written; it lists the
Windows counters that give the same numbers. The programs of the checks are
there for x86-64 and arm64, so a guest of each kind can run them.
