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
* Memory is the memory that belongs to the browser alone, for all its processes,
  minus the same browser on `about:blank`. On Linux it is the anonymous and
  shared part of PSS, with swap. On Windows it is the private working set, and
  the report also gives the commit. RSS and the working set count shared pages
  many times. A sample counts only when the guest still answers after it.
* One run is one new boot. The targets run in the order A B B A. A sample with
  more than 1% steal time is discarded, and a new run replaces it. A Windows
  guest cannot read its steal time. There the harness runs a fixed loop on the
  measured CPUs before and after each timed command, and the report shows its
  spread.
* A ratio compares the runs of one round, because they are neighbours in time.
  The report gives the estimate of Hodges and Lehmann and the exact 95% interval
  of the signed-rank test. A difference is reported only when that test gives
  p < 0.05 and the complete interval is outside the noise limit. Fewer than 6
  rounds with good samples of both targets give no verdict.
* The report never mixes two builds, hosts or browsers, and it gives a mean only
  when all rows of the mean are there.
* A pack is code that was translated ahead of time from a profile of programs. So
  the jobs of a profile are not a fair test of a pack. The set `unseen` has jobs
  that no profile contains, and a claim names the origin of the pack.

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

### Windows

You need Node 24, Git for Windows (its shell) and Edge or Chrome. The harness
does not change Windows. A Linux host makes the files, and Windows gets a copy:

1. On Linux: `tools/setup.sh alpine`, then
   `node run.mjs --targets native-alpine,native-alpine?work=1.2 --repeats 0`. It
   writes `references.json`, the native outputs.
2. Copy the files that `tools/setup-windows.sh` lists, and `references.json`.
3. On Windows: `tools/setup-windows.sh`. It checks the files and builds
   `winjob.exe` with the compiler of .NET Framework.
4. Set `BENCH_REFERENCES`, and use the profile P0, P0C or L4.

Start a session from a shell that stays open. When the session of `ssh` ends,
Windows cannot start new programs in it.

## Before each publication: the scoreboard

```sh
node score.mjs --url URL                      # 3 rounds, 10 min; writes score.json
node score.mjs add score.json --file SCORE.md  # one line for this version
```

It shows what a user gets: the first and the later visit, the memory at rest,
the delay of a key, three small jobs, and if files were kept. The second command
exits with 3 when a number is more than 10% worse than in the version before on
the same system, when a file was lost, or when a unit failed. Then do not
publish. It is a warning and not a verdict: 3 rounds cannot prove a small change.

Small losses add up, so there is a second comparison, with the best version that
was ever public:

```sh
node score.mjs best score.json --file SCORE.md
```

It multiplies the changes of all lines, because machines differ in speed and
only two versions on one machine can be compared. It exits with 3 when a number
is more than 10% behind the best. Such a product also collects the noise of each
line. So measure the two versions in turns (`--against`, for the starts also
`--starts 12`), and then repair it, or write the reason into the file:
`* BUILD COLUMN: reason`. For that column the count begins again at that build.
`* BUILD COLUMN up to 15%: reason` allows it for this one build only, and the next
version is compared with the best one again.

`accepted.json` names the numbers that may get worse, each with a limit and the
reason, for a decision that is worth it (a longer first visit, because setup
now loads the whole system). It counts only against the build in `against`, so
it ends with the next version.

## After each release: four commands

```sh
node site.mjs --rounds 5                 # the live page; it needs no SDK; 20 min
node series.mjs compare --ours NAME      # work and unseen jobs, L4; 7 rounds, 3 h
node series.mjs stress --ours NAME       # the stress profile laptop-4gb; 6 rounds, 1 h
node series.mjs compiler --ours NAME     # cc1 and its memory, L4; 6 rounds, 1.5 h
```

NAME is a directory `$BENCH_WORK/dist/NAME` with the SDK of the release: its
`dist` (`web.mjs` and the files that it loads), `unkernel.wasm`, and `packs/`
with `packs.json`. More than one name is possible (`--ours old,new`). The first
column is always the npm unkernel; `--targets BASE,B,C` takes other ones.

* Each command prints the directory of its results. `report.md` there has all
  rounds that ended, and `series.json` the state.
* A stop of the machine costs one round: `node series.mjs compare --resume DIR`.
* The exit code is 0 when all is good, 2 when an output was false or a run
  failed (the report names it), and 1 when two rounds in a row had a fault.
* Before 6 rounds the report says "No verdict". Do not publish such a ratio.
* When a pack was made from a job of the set `unseen`, first replace this job.
* On Windows, keep the shell open, and set `BENCH_WORK`, `BENCH_LOCK` and
  `BENCH_REFERENCES`. Copy the results to another machine after each round.

## Run

```sh
node selftest.mjs unit                  # the harness itself, some seconds
node selftest.mjs host                  # the limits and counters of this system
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
| L4 | 2 CPUs, and the guest memory that a PC with 4 GB gets (512 MiB). Use it on Windows. |
| L4-slow, L4-rate, L4-memory, laptop-4gb | Stress tests on Windows, see below |
| P1 | 2 CPUs, 2 GiB, swap 4 GiB, disk and swap with 8 ms for each request |
| P2 | 2 CPUs, 1 GiB, no swap, the same disk |

The stress profiles add one control each to L4, and `laptop-4gb` has two of
them. A helper takes the first 60% of each 8 ms of both CPUs, so each CPU is 2.5
times slower (`slow`). It works in pulses, so a timer of the browser can be late
by 5 ms; the report counts the helper as a foreign program. An
allocation above 1 GiB of commit fails (`commitMax`). Windows adds the refused
request to the highest commit, so a value above the limit shows a refusal.
`cpuRate` limits the CPU time of the complete browser; it is exact over 10
seconds, but a time of one second can be 20% off. The controls end with the
session and change nothing in Windows. The results are from a server under
stress, **not from a laptop**: the disk, the caches, the paging, the graphics and
the battery of a laptop are not in them. `tools/laptop/` has a test for a person
with a real laptop.

P1 and P2 need Linux. They imitate the cores, the memory and the disk latency of
a weak laptop. They do not imitate an old core: report ratios, not absolute times. The group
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
| `memory`, `used` | `memory-prompt`, `memory-used` | MiB in RAM above the blank browser, at the prompt and after the checks |
| `release` | `memory-kept` | of 128 MiB written to `/tmp` and removed, the part that the host did not get back |
| `idle` | `idle-cpu` | CPU use at the prompt in 30 s, above the blank browser |
| `python` | `python-first`, `python-later` | import of `json`, `ssl`, `asyncio`: the first run after a boot, and the third |
| `syscalls` | `command`, `sys-*` | one empty program; the cost of one operation, without the start of the program |
| `storm` | `storm` | 200 `sh -c`, the workload of podvm |
| `coremark` | `coremark` | 12000 iterations; the CRC values are checked |
| `shell` | `shell-loop`, `sort`, `sha256sum`, `gzip`, `fs-walk` | programs of the distribution, inputs in the page cache |
| `sqlite` | `sqlite` | `speedtest1 --size 10 --verify` on the root disk |
| `files` | `file-*` | 64 MiB write with fsync, 64 MiB cold read, 4 KiB cold random reads, 4 KiB writes with `fdatasync`, small files |
| `firstjob` | `first-job` | from the start of the visit to the answer of a first Python command, given at once at the prompt. A build that loads more behind the prompt pays here. |
| `cc` | `cc3`, `build17` | the C builds of podvm (experiments 504 and 516), with its sources. Long. Not in the default set. It needs `alpinecc`. |
| `unseen` | `unseen-*` | Jobs that no pack was made from, on `debianwork`. Not in the default set. |
| `work` | `work-*` | Jobs at a terminal, on `debianwork`. See below. Long: 11 minutes for each run. Not in the default set. |

`checks/stubs.mjs` describes two checks that other work packages own: the boot of
systemd, and durability.

A sync write is fast when the guest does not send the flush to the disk. On P1,
the sample has `flushesPerSync`: the flushes that arrived at the device for each
`fdatasync`. A value below 1 means that the guest loses synced data at a power
cut.

## Real work

The set `work` has jobs that a person does: `apt-get install`, `git clone` and a
commit, `configure` and `make` and the tests of zlib, a Python summary of a CSV
file, `npm install`, `grep` and `find` in `/usr`, `tar` with `zstd`, and typing
in `vim`. Each job runs two times in a new boot, and its result is checked. No
job uses a network: the package repository, the git repository (Redis, 1000
steps of history) and the npm registry are on the disk of the guest. So the
times do not contain a download.

The report has one line for each job, with the ratio to native Linux and a
verdict. `checks/limits.mjs` has the limits. They were fixed before the first
run in a guest. On Windows, `--native DIR` of `report.mjs` takes the ratio from
a session of `native-debianwork` on a Linux host.

The set `unseen` compares two builds. It has a C library with its tests, a Python
program, a new git repository with 40 commits, and a node program. Their files
are not on the disk of the guest: they come from `$BENCH_WORK/unseen`. When a
pack is made from one of these jobs, replace the job. `--jobs a,b` runs a part of
the jobs of `work` and `unseen`.

The delay of a key goes from the key to the frame after `xterm.js` drew the
answer of `vim`. The browser is headless, so the time of a real monitor is not
in it. The native delay ends at the answer, because there is no screen.

`node profile.mjs unkernel-debianwork` shows which program takes the time of the
job "build". It puts a wrapper around `cc1`, `as`, `ld`, `make`, `sh` and the
other programs. It is one run, so it finds the slow program and proves no gain.

## The live page

`node site.mjs` opens the public page in a new profile of the browser and
measures what a new user sees: the time and the bytes from the click on "Start
Linux" to the first answered command, then a second and a third visit. All of
the browser goes through a network line of a known speed (`lib/line.mjs`), one
time with no limit and one time with 20 Mbit/s and 40 ms. The 40 ms are added to
the real way to the site, which the report shows. Run it after each new
version of the page. The record names the build.

## Targets

`targets/index.mjs` has the names, the options and the interface. A target needs
only `boot()`, `exec()` and `stats()`. `targets/own.mjs` says how to measure our
own runtime: put its SDK in `$BENCH_WORK/dist/own`, and use the name
`own-alpine`.

The targets `native` and `qemu` need a Linux host. On Windows, the target
`windows` has only four samples: `coremark` and `sqlite` are the same source
with the same compiler and flags, and `sha256sum` and `gzip` are the GNU
programs of Git for Windows. Debian has the same GNU programs. Alpine has
BusyBox, so there the ratio also compares two programs.

All that depends on the operating system is behind `lib/system.mjs`:
`lib/linux.mjs` has control groups, and `lib/windows.mjs` has job objects. The
programs of the checks are there for x86-64 and arm64, so a guest of each kind
can run them.
