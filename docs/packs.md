<!-- SPDX-License-Identifier: 0BSD -->
# Guest program packs

Use [the translator manual](../aot/README.md) to build a base pack or an
application pack. A pack identifies guest code by its page contents.
Verify it against the executable from the image or tools disk that will
use it.

## Check pack selection

Run `sh scripts/aot-test.sh abi`. The quick suite also runs this check.
It builds two guest programs with different code pages. The first writes
to the console before it enters a loop. The host loads its pack at that
write and checks that translated instructions run. With the foreign pack
alone, the same guest must finish with zero translated instructions.

The normal setup builds both memory widths of the harness. With prebuilt
inputs, set `LLVM`, `UNKERNEL`, `AOT_HARNESS` (32-bit memory) and
`AOT_HARNESS64` (the Zig output before memory lowering). Without the
last file the test covers only the 32-bit kernel.

## Check Node on a tools disk

The Node check uses the upstream Linux arm64 build of Node 24.24.0. The
set5 base image does not include this executable. The SHA-256 digest of
`node-v24.24.0-linux-arm64.tar.xz` is
`1d72b6c0f94bed300f455af7a57c373b1b899cf6768c51176b336a200db5de31`.
The digest of its `bin/node` is
`b8f5804352b9aa4f85b08680b5f0f9d98b3fa1f8962ba6666b81bc9d4e1bc04d`.

Copy the executable to `node-root/node`. Make a disposable tools disk.
Run these commands from the repository root. Set `SDK`, `IMAGE`,
`KERNEL`, `BASE_PACK` and `LLVM` to the inputs for the test. The base
pack must be in a directory named `deb50` for these variant names.

```sh
truncate -s 180M node.ext4
mkfs.ext4 -q -L aotnode -d node-root node.ext4
printf 'setup\t%s\n' 'mkdir -p /run/aot-node; mount -o ro /dev/disk/by-label/aotnode /run/aot-node; /run/aot-node/node --version' >node-jobs.tsv
awk -F '\t' 'BEGIN { OFS="\t" } { print $1, "export PATH=/run/aot-node:$PATH; " $2 }' \
  aot/test/node.tsv >>node-jobs.tsv
run_node_check() {
  node aot/test/boot.mjs --src "$SDK" --bundle "$KERNEL" --image "$IMAGE" \
    --packages node.ext4 --jobs node-jobs.tsv "$@"
}
run_node_check --variants interp --record node-profile.json
mkdir node-report
python3 aot/aot.py --profile node-profile.json --root node-root \
  --report-dir node-report --words 10000 --workload node -o nodepack
UNKERNEL="$SDK" node aot/about.mjs --kernel "$KERNEL" \
  --offer nodepack/pack.wasm >nodepack/packs.json
run_node_check --packs "nodepack/pack.wasm,$BASE_PACK" \
  --offer-manifest nodepack/packs.json --variants 'deb50&nodepack,nodepack,jit'
```

The first job starts three Node processes. The second job checks a Buffer
conversion and its byte sum. On set5, the conversion printed
`true 8355840`. All three variants gave the same output. The pack had
10,087 guest instructions in 353 functions. On its own it retired
274,097,951 translated instructions. The combined count includes the base
pack. These results apply to the upstream binary with the digest above.

## Test release and acquire on two CPUs

This test pins one guest thread to each of two CPUs. The producer writes
a 64-bit message and publishes its number with a release store. The
consumer uses an acquire load, checks the payload and acknowledges it.
Both threads increment the same atomic counter.

Build a static test program and put it on a disposable disk:

```sh
mkdir smp-root
zig cc -target aarch64-linux-musl -O2 -mno-outline-atomics -static -pthread \
  aot/test/smp.c -o smp-root/message
truncate -s 16M smp.ext4
mkfs.ext4 -q -L aotsmp -d smp-root smp.ext4
printf 'message\t%s\n' 'mkdir -p /run/aot-smp; mount -o ro /dev/disk/by-label/aotsmp /run/aot-smp; timeout 120 /run/aot-smp/message' >smp-jobs.tsv
node aot/test/boot.mjs --src "$SDK" --bundle "$KERNEL" --image "$IMAGE" \
  --cpus 2 --packages smp.ext4 --jobs smp-jobs.tsv --variants jit --show
```

The set5 JIT control completed with two CPUs and 512 MiB. It printed
`50000 messages, 100000 increments` and exited zero. The binary contained
LDAR, STLR, LDXR and STXR. Build a trial pack from the same executable. Set `LLVM` to the LLVM 22
binary directory. This test uses interface 1, 32-bit shared memory and a
kernel that checks the code epoch when a pack returns.

```sh
python3 aot/test/smp.py
python3 aot/aot.py --abi 1 --smp -j2 --workload smp-litmus \
  -o smp-pack smp-root/message
node aot/test/boot.mjs --src "$SDK" --bundle "$KERNEL" --image "$IMAGE" \
  --cpus 2 --packages smp.ext4 --jobs smp-jobs.tsv --packs smp-pack/pack.wasm \
  --variants jit,smp-pack --pack-counts --show
```

The experimental SMP pack returns to the kernel after at most 64 guest
instructions. It uses atomic operations for aligned acquire loads and
release stores. The message test checks guest output and reports pack
instructions. Kernel code invalidation, installation on secondary CPUs
and single-job performance still require separate checks.

## Check the effect of grep on repeated searches

Use the executable from the image under test. Set `GREP_ELF` to that
file. Set `BASE_PACK` to the matching base pack. Run the two search jobs
from the standard workload. Record both jobs in a single guest so the
second search uses the guest file cache.

```sh
mkdir search-test
awk -F '\t' '$1 == "search-first" || $1 == "search-later"' \
  aot/test/jobs.tsv >search-test/jobs.tsv
test "$(wc -l <search-test/jobs.tsv)" = 2
run_search() {
  node aot/test/boot.mjs --src "$SDK" --bundle "$KERNEL" --image "$IMAGE" \
    --jobs search-test/jobs.tsv "$@"
}
run_search --variants interp --record search-test/profile.json
interface=$(UNKERNEL="$SDK" node aot/about.mjs --kernel "$KERNEL" --interface)
python3 aot/aot.py --abi "$interface" --profile search-test/profile.json \
  --words 10000 --workload grep -j2 -o search-test/grep "$GREP_ELF"
mkdir search-test/base
ln -s "$(realpath "$BASE_PACK")" search-test/base/pack.wasm
run_search --host chromium --pss --pack-counts --runs 2 --show \
  --packs search-test/grep/pack.wasm,search-test/base/pack.wasm \
  --variants 'jit,base+late,grep&base+late,grep+late' --json search-test/check.json
```

Set `CHROMIUM` to the Linux browser executable for the last command.
Each round uses a fresh copy of the same guest disk. The second round
runs the variants in reverse order. Compare the raw job output, time to
prompt, time of each search, pack entries per job and process memory.
The SDK uses the first matching pack for a shared page. Keep the pack
order when repeating a measurement. Process memory includes the whole
browser. The server and browser stay open across variants.

## Build and check a Firefox pack

Use a desktop image that contains Firefox ESR and Python 3. Set `SDK`,
`KERNEL`, `IMAGE` and `CMDLINE` to the matching SDK source directory,
kernel, desktop EROFS file and text file with the guest command line.
Set `LLVM` to the LLVM 22 binary directory.

The fixture opens a local page in a fresh Firefox profile. It checks
the screenshot dimensions and page colour. Each run starts a disposable
guest with 1536 MiB and one CPU. The sparse data disk keeps its written
blocks in memory. Use a fresh output directory.

```sh
mkdir -p firefox-test/root/usr/lib/firefox-esr
firefox_trial() {
  node aot/test/firefox.mjs --src "$SDK" --bundle "$KERNEL" --image "$IMAGE" \
    --cmdline "$CMDLINE" "$@"
}
firefox_trial --elf firefox-test/root/usr/lib/firefox-esr/libxul.so
firefox_trial --record firefox-test/first.json
firefox_trial --record firefox-test/second.json
for words in 10000 25000 50000; do
  out="firefox-test/pack-$words"
  mkdir "$out"
  python3 aot/aot.py --root firefox-test/root --report-dir "$out" \
    --profile firefox-test/first.json --profile firefox-test/second.json \
    --words "$words" --workload firefox -j2 -o "$out"
  firefox_trial --pack "$out/pack.wasm"
done
```

The first run verifies the library digest against its guest file. Each
recording must render the page and contain instruction counts. Each pack
must render the same page and retire instructions during the job. The
result includes elapsed time and the instruction count for this workload.
Read `omitted.jsonl` in each output directory for the exclusion reason
and address of each omitted function. This test explicitly loads the
pack at startup. The desktop interaction and on-demand load checks
require their own workloads.

## Check a late pack on the release kernel

Set `SDK`, `KERNEL`, `IMAGE` and `IMAGE_JSON` to the matching release
inputs. Use a fresh directory in `FIXTURES`. Set `LLVM` to its bin
directory. The guest runs three times on one CPU and a disposable disk.
Only the third run must retire translated instructions.

```sh
mkdir "$FIXTURES"
python3 aot/test/abi_guests.py "$FIXTURES"
version=$(UNKERNEL="$SDK" node aot/about.mjs --kernel "$KERNEL" --interface)
for guest in guest foreign; do
  python3 aot/aot.py --abi "$version" -j1 -o "$FIXTURES/$guest.pack" "$FIXTURES/$guest"
done
node aot/test/abi-boot.mjs "$SDK" "$KERNEL" "$IMAGE" "$IMAGE_JSON" "$FIXTURES"
```

## Repeat a release build

Use a clean checkout at the same commit on both builders. Install the
LLVM tools from the checked archive. Build fsck.erofs from the checked
erofs-utils source. Set `LLVM` to the bin directory, `FSCK` to the
extractor and `UNKERNEL` to the patched SDK. Set `CPUS` to the job limit.

Run `python3 aot/release.py tool-id` on the trusted tool installation.
Keep that SHA-256 outside the build artifact as `TOOLS_SHA256`. Both
builds need the same five LLVM executables and the same extractor bytes.
A version string or a hash calculated from the cache under test does
not establish their origin. The runner supplies Python, Node, shared
libraries and the SDK. The tool digest does not cover these inputs.

```sh
python3 aot/release.py build "$INPUTS" "$FIRST" --tools-sha256 "$TOOLS_SHA256"
sha256sum "$FIRST/origin.json"
```

Send the origin digest as a separate job output. Give the second job
that value as `ORIGIN_SHA256`. Transfer the first build directory.

```sh
python3 aot/release.py build "$INPUTS" "$SECOND" --tools-sha256 "$TOOLS_SHA256" \
  --replay "$FIRST" --origin-sha256 "$ORIGIN_SHA256"
```

The first command records one boot and the jobs. To use published
recordings, add `--published DIR` to the first build. Give the files
their release names from `inputs.lock.json`. A missing or changed
recording stops that build. Replay copies both checked recordings and
uses weights 10 and 1. It checks the image, kernel and command line
against the release lock. The builder reads private copies of these three
files from one directory. It checks both pack files and the source, ABI,
selection, coverage and omission tables. The two origin files can differ
in date and runner details. Publish only after both commands succeed.

Run `python3 aot/test/release.py` for the input refusal tests. These
tests use a small substitute builder. A full byte comparison requires
the release image and two runs of the translator.

Run `python3 aot/test/repeat.py` with LLVM to compare real translator
output for two generated ELF files. It varies the directory order, build
path, Python hash seed and compiler job count. It checks the pack and
the file, coverage and omission reports.

Each profile supplied to the translator must contain executed instructions
or observed entries. A good boot profile cannot cover an empty jobs
profile. A count row needs a page offset and an instruction count for
each block. The translator rejects a trailing offset.

## Measure the first Firefox window

Build the site with the release kernel, base pack, Debian image, and the
`desktop` and `browser` selection. Set `OUT`, `TEST_WORK`, `WORK`, `CHROME`
and `NODE_PATH_DIR` as for `app/test/desktop.ts`. Use the same release and
CPU allocation for each comparison.

```sh
node aot/test/firefox-start.mjs 9
```

Each round starts with a new host browser profile. Setup installs the two
layers. On a fresh desktop the taskbar can appear before the welcome
note. The test waits for the note where the guest screen can show it,
clicks its button, and checks the saved dismissal before measuring.
The clock starts at the pointer event on the Firefox button. The
test records two times on the page clock. `windowMs` ends at the first
sample with the back arrow, forward arrow and menu of the release toolbar.
This bounds the time to a drawn window. The frame can appear earlier.
`ms` ends when the Firefox mark on New Tab or the blue Search button on
the local Start page appears. Both checks use guest pixels. The test checks
the active title and the Firefox executable after paint. It closes Firefox and waits for its
process to end before the next launch. For the third launch it saves the
machine, closes the browser, and verifies that the new browser resumes it.

Each launch prints the elapsed milliseconds and the counters on both sides
of the click-to-paint interval. Guest network bytes and image fetch bytes
measure different interfaces. The JIT byte count measures generated code.
The largest renderer uses anonymous memory on Linux and private working
set on Windows. Compare memory within the same OS. The last table requires
three completed launches in every round. A missing toolbar sample gives
`windowMs: null`. The toolbar table gives a median only when every round
has a toolbar sample. `FIREFOX_DIAG=1` also lists guest
windows during a long launch. Use that mode for diagnosis only.

For a separate diagnostic run, use a disposable site build. In its build
shell, after `app/build.sh page`, run the commands below. Set `DESKTOP` to
the same desktop part that the site used. Point `OUT` at a separate test
site. Keep the ordinary site for the timing gate.

```sh
"$NODE_PATH_DIR/.bin/esbuild" aot/test/firefox-worker.mjs --bundle --minify \
  --platform=browser --format=esm --target=chrome137 --external:node:* \
  --alias:unkernel-sdk="$WORK/sdk/js" --outfile="$WORK/page/vm-worker.js"
node app/pack.ts
node aot/test/firefox-start.mjs 1
```

The diagnostic build takes an extra sample, `atWindow`, after it detects
the toolbar. Compare its counters with `before` for launch to toolbar.
Compare `after` with `atWindow` for the remaining work. Each worker
sample has `askedAt` and `receivedAt` on the page clock. Subtract
`clickAt` to see how far the request and reply are from the paint.
The ordinary release takes no extra sample at the toolbar. `jitCompileMs` comes
from the SDK's compile call. It includes module creation and installation.
`imageReadPendingMs` counts time with one or more asynchronous reads of
an image outstanding. `kernelIdleMs` counts time that guest CPU 0 spends in
its idle wait, including a wait still in progress. This can overlap a pending
image read. It cannot identify the process that waited. `packInsns` counts guest
instructions in all active packs. These counters do not partition the
elapsed time. Profile creation and other guest work still need controlled
trials. Do not publish this worker or use its times for the speed gate.

The diagnostic worker also returns one row per mounted image under
`images`, in disk order. Match each digest to the release manifest.
Subtract the samples to obtain read calls, bytes read from RAM and disk,
bytes fetched, and time inside the synchronous part of the read call
(`syncMs`). This time includes copying and cache work before the read
returns. On the writable guest disk, `dataReadBytes`, `dataWriteBytes` and
`dataFlushes` count requests in bytes or flush calls, including failed requests.
`dataBusyMs` counts time with any such request open. These intervals can overlap image reads and JIT work.

Use the raw log to make a table of the observed intervals.

```sh
python3 aot/test/firefox-costs.py firefox-start.log
```

The table includes completed paints from a partial run. Use the runner exit
status and its round counts for a full series. Elapsed time uses the page
clock. The other columns use changes between worker samples. With a toolbar
sample the table splits the interval at that observation. A stock worker
reports the toolbar time when seen. Its image byte counts cover the full
interval from click to page. The offset columns show when the page sent
each stats request and received its reply, relative to the corresponding
paint or click. A positive offset is late. Paint times are rounded to
the nearest millisecond.

Use the following two views for the I/O details.

```sh
python3 aot/test/firefox-costs.py firefox-start.log --view images
python3 aot/test/firefox-costs.py firefox-start.log --view guest
```

The image table matches mounted images by SHA-256 across samples. Look up
each digest in the release manifest. A background fetch can bring bytes
while the guest makes zero read calls to that image. The read time covers
only the synchronous part of each guest call. The guest table uses the
guest counters before the click and after page detection. It includes
traffic from all guest processes and shows the state of the profile
registry at both checks. These checks cannot time creation of the profile.

### Compare a saved Firefox window

```sh
node aot/test/firefox-start.mjs 9 saved-desktop
node aot/test/firefox-start.mjs 9 saved-window
```

This test uses a new installation for each round. After setup it opens
Firefox once, hides its window with the taskbar button, saves Linux, then
restarts the host browser. The first measured click must show the same X
window with the same guest process ID and process start time. The second
and return cases start Firefox after the process exits, as in the stock
test. The extra `prepare` row measures the initial launch. Exclude it
from the three launch medians.

Record the setup time, preparation time, total saved bytes and desktop
memory before the click. Preparation includes the save and the identity
checks. The saved-desktop control saves the same fresh desktop with no
Firefox process. Compare its snapshot size with the saved-window size.
For both trials, `resumeMs` starts when the open host browser opens the
tab. It ends when Linux reports a resume. `tabToDesktopMs` ends when the
desktop and its taskbar are ready. The test clicks the desktop button only
if the terminal is visible. Compare these times and the renderer memory
at that point across the two settings. Keep the
ordinary stock setup as the user-facing baseline. This trial prepares one local save after setup. A change to the
setup wizard needs a separate end-to-end check.

### Use the staged release for a test build

A static site contains the kernel, image, base pack and layers. Supply
the three sidecars from its release lock in `SIDECARS`. They are
`web-arm64.kwroot.json`, `debian-desktop.json` and `debian-desktop_firefox.json`.
Use a new `INPUTS` directory and a separate output directory for the trial.

For release three, use public build `bec78e4bff28`. Take its lock and
Debian selection test results from the same revision. The current page
also requires the package test results for the same Debian image.

```sh
rev=77f35db6f7fbea980eaf9901f908323aa81adc51
git show "$rev:inputs.lock.json" > "$TMPDIR/r3.lock.json"
git show "$rev:app/systems/debian/tried.json" > "$TMPDIR/r3.tried.json"
python3 aot/test/firefox-inputs.py --lock "$TMPDIR/r3.lock.json" --tried "$TMPDIR/r3.tried.json" "$PUBLIC_SITE" "$SIDECARS" "$INPUTS"
export SYSTEMS="$INPUTS/system" UNKERNEL_WASM="$INPUTS/unkernel.wasm"
export IMAGE="$INPUTS/web-arm64.kwroot.erofs" PACKS="$INPUTS/packs" LAYERS="$INPUTS/layers"
sh app/build.sh sdk
sh app/build.sh page
python3 aot/test/firefox-inputs.py --check-site --lock "$TMPDIR/r3.lock.json" "$OUT"
```

The rebuilt site must serve both desktop selections and all seven assets.
Use the original public site for stock startup times.

### Find the code that runs between click and paint

For a separate diagnostic build, use `aot/test/firefox-sample-worker.mjs`
in the same bundle command as `firefox-worker.mjs`. Set `FIREFOX_SAMPLES`
to a new output directory before the run. The SDK samples one user
instruction per million on the single guest CPU. Each file gives the
increase at each executable file offset during one launch. Anonymous
code has a process ID and a virtual address. The report includes unknown
samples and the number the kernel dropped. Sampling gives instruction
shares. It does not measure seconds or the cost of a guest instruction.
Use the ordinary site for the time and memory gates.
To check the sampler on a diagnostic site, set `OUT` to that site and run
`node aot/test/firefox-worker-test.mjs sample`. This starts a guest and
checks a real interval with zero dropped samples.

To select code for the drawn window, set `FIREFOX_SAMPLE_UNTIL=toolbar`
and use a fresh `FIREFOX_SAMPLES` directory. The test stops the sampler
when it observes the navigation toolbar. The request reaches the guest
worker after that observation. The test still verifies page content and
the foreground process. The first file is `stock-1-first-toolbar.json`.
Use it as the profile input below. The default profile ends at page
content. Keep the endpoint and sample digest with each candidate.

### Build a pack from sampled Firefox functions

Use the `stock-1-first.json` sample from the diagnostic site. Put copies
of the named AArch64 files from those release disks under `ROOT`, at
their guest paths. For example, use `dump.erofs --cat --path=NAME IMAGE`
with the Firefox layer for libxul, Firefox and mozsqlite. Use a fresh
output directory.

```sh
python3 aot/test/firefox_pack.py --words 50000 "$SAMPLES/stock-1-first.json" "$ROOT" "$TRIAL" \
  /usr/lib/firefox-esr/libxul.so /usr/lib/firefox-esr/firefox-esr /usr/lib/firefox-esr/libmozsqlite3.so
```

The test maps each sampled file offset through its executable segment.
It ranks whole functions by samples per source word. The selection lists
each address, input digest and weight. Add `--select-only` to inspect the
selection without LLVM. A build also records the page hashes in the pack's
`marks` list. An on-use loader can match those pages when Firefox runs.
The stock release and the paired startup trial load their selected packs at
startup. Measure on-use loading separately. The build uses one compiler job. It refuses a
pack above 40,000,000 bytes. Measure the actual download and total layer
growth on the site. The selection count alone cannot establish coverage
at run time or a gain in speed.

For a partial-function trial, use the first-toolbar profile and add
`--radius 16` to the same command. The builder keeps each function entry
and up to 16 words on each side of each sampled word. It joins overlapping
ranges. It ranks functions by samples per retained word and applies the
same total word limit. The selection records the start and exclusive end
of each range as guest addresses. The normal command keeps whole functions.
Use `--independent-first PROFILE` with `firefox_coverage.py` to check
a separate fresh installation before a timed comparison. The reader
reuses the original selection for all four profiles.

Run `python3 aot/test/firefox_ranges_test.py` with LLVM and Node to check
the control, the exit at an omitted word and entry after a gap.

### Check that Firefox uses the candidate pack

Build the diagnostic worker above. Package two sites with that worker and
the same guest layers. Give the first site an empty pack directory. Give
the second site a directory with only the candidate wasm file. Use a fresh
installation for each command.

```sh
export FIREFOX_COMPARE_PACK=$(sha256sum "$TRIAL/pack.wasm" | cut -d' ' -f1)
OUT="$OFF_SITE" node aot/test/firefox-start.mjs 1 no-pack
OUT="$SOLO_SITE" node aot/test/firefox-start.mjs 1 solo-pack
```

Each launch checks the active pack count and pack errors. The solo pack
must retire instructions between the click and toolbar samples. The off
case requires zero pack instructions, requests and bytes. The last two
counts cover the full visit. The toolbar sample follows paint detection.
Use the ordinary paired sites for elapsed time.

### Compare a first launch without guest network traffic

Build a test site with `aot/test/firefox-net-worker.mjs` in the worker
bundle command above. Keep the same site for both cases.

```sh
node aot/test/firefox-start.mjs 1 network-control
node aot/test/firefox-start.mjs 1 no-network
```

To check the worker independently of a Firefox launch, run
`node aot/test/firefox-worker-test.mjs network` on the network trial site.
It tests both card settings, a repeated operation and reconnection.

Both cases check that the virtual gateway replies, stops replying when the
card drops frames, and replies again. At the first click the test starts
a fresh count. The control forwards frames in both directions. The trial
drops them. It restores the card when it observes the toolbar and checks
the gateway again after paint. The image server and guest agent stay
available. The log gives probe and launch frames separately, with the
toolbar and restore clocks. The counts cover all guest processes.

### Compare a prepared Firefox profile

`prepared-profile` registers an empty profile on a fresh installation.
Firefox keeps all release preferences. After each paint the test checks
that the foreground process holds its Places database open.

`initialized-profile` opens that profile normally and closes Firefox.
Its control does the same, then moves the filled profile and its local
cache aside. Both power off the disposable guest and verify a cold boot.
The test checks the database before the click and its open file after paint.
The comparison measures the effect of profile contents with a warmed host
cache. Setup time includes preparation in the readiness clock. A shared
layer still needs a separate installation test and a compressed size.

### Compare startup choices in pairs

For a pack, package the same ordinary page twice. Keep each base pack with
its original name. Put `zz-firefox.wasm` last in the extra pack directory.
For a trial on one site, give the control and the candidate the same worker.
Use the network control worker for `no-network`.

```sh
python3 aot/test/firefox-compare.py "$BASE_SITE" "$EXTRA_SITE" --pairs 9
python3 aot/test/firefox-compare.py "$PUBLIC_SITE" --trial saved-window --pairs 9
python3 aot/test/firefox-compare.py "$PUBLIC_SITE" --trial saved-window --control stock --pairs 9
python3 aot/test/firefox-compare.py "$PUBLIC_SITE" --trial prepared-profile --pairs 9
python3 aot/test/firefox-compare.py "$PUBLIC_SITE" --trial initialized-profile --pairs 9
python3 aot/test/firefox-compare.py "$NET_SITE" --trial no-network --pairs 9
```

Each pair uses two fresh installations and alternates their order on the next pair.
The saved-window trial uses an empty saved desktop as its default control.
Use the stock control to measure the cost against ordinary setup.
For a pack, the test checks both manifests, the page files and the pack digest.
The base case must request zero candidate bytes. The extra case must receive the whole pack.

The byte totals cover static response bodies served before the first click and
through the final Firefox close. They exclude HTTP headers. The pack row counts
its own requests and bytes. A zero-byte control has no percentage change.

Read the launch medians and paired differences for all three launches. The cost
table includes setup, the first desktop, memory of the largest renderer, and
tab open through to the restored taskbar. The setup-to-click readiness clock also
includes preparation and restore for a saved window. For the tab memory limit,
the paired runs sum all processes of the browser with one tab. They subtract
the same browser's total on its empty page three seconds after launch.
Each installation supplies its own empty reference for all three launches.
Compare the desktop time and this memory difference against the 10% limit
on the same OS. The largest renderer is a separate diagnostic. The table gives the median and maximum percentage change
across complete pairs. A cost on only one side has no percentage change.

For Windows timing, set `FIREFOX_REQUIRE_EDGE=1`. The test checks Windows and the
Edge browser identifier before setup. Keep the raw rows with the site and CPU allocation.

For a completed nine-visit stock run, check the runner log before using a
score. Supply the expected site build, full release digest and base pack
digest. Repeat `--pack` in manifest order for a site with several packs.

```sh
python3 aot/test/firefox_baseline.py "$LOG" --build "$BUILD" --release "$RELEASE" --pack "$BASE_PACK" --host linux
```

Use `--host win32` for Edge. The reader checks each setup, both paints
and the restore in each visit. It recomputes all six printed summaries.
Keep the actual CPU allocation with the table.

The Windows runner gives each command 60 minutes. Run three groups on the
same Windows machine. Select the public site archive
`testing/site-28cbff7730f3.tar`. Use these three lines as the commands
of **one job**. Its 90-minute limit still applies.

```sh
sh aot/test/firefox-stock.sh edge 1
sh aot/test/firefox-stock.sh edge 4
sh aot/test/firefox-stock.sh edge 7
```

Each command checks the hash of the static site before opening the browser.
This reads site files into the host file cache. Each visit starts with a new
browser profile and a new guest installation. On Linux, use
`sh aot/test/firefox-stock.sh linux nine` on the allocated machine.
For the one-CPU and half-CPU series, set `FIREFOX_CPU_PERCENT=100` and
`FIREFOX_CPU_PERCENT=50`, respectively. The percentage is the total capacity in units of one CPU.
Keep the affinity with the result, including when several logical CPUs
share one quota. The launcher reads the benchmark process's affinity and
the quotas of its visible cgroup and parents before and after the visits.
It does not change the allocation. The host owner must confirm any
limits outside the box. Pass the same value to the baseline reader with
`--cpu-percent` to check both samples against the requested allocation.

Pass the complete Windows artifact `log.txt` to the baseline reader with
`--host win32`. It checks each step exit, the visit numbers from 1 to 9,
the three local summaries for each paint and the common browser version.
It computes the final median from the nine launch times.

To check coverage of a Firefox toolbar pack, use its selection file, the
three profiles from the same visit, and the exact guest ELF files.

```sh
python3 aot/test/firefox_coverage.py "$elf_root" "$selection" \
  "$first_profile" "$second_profile" "$return_profile" --omissions omitted.jsonl
```

The first profile must match the digest in the selection. The reader
checks the ELF digests and repeats the function selection. It counts a
sample once if several loop regions contain the same source word.
“General helper” means the decoder calls `pk_gen` or `pk_genv`.
“Interpreter exit” means the pack yields at the sampled word. “Outside
blocks” means the function was selected but no pack region contains that
word. The JSON lines file gives the guest path, function, address and
reason for each discovered function outside the selection. Omit
`--omissions` to print only the table. Use a solo retirement run to check
execution and a clean paired run to measure time.

To train on two fresh installations, give the builder `--train-with` and
the first-toolbar profile from the second installation. Keep the word limit
fixed for each comparison. The builder adds the instruction samples from
both visits. They must use the same page build, release and sample period.
Give the coverage reader the same two training files. Use
`--independent-first` with a third installation to check the result.
The selection records both training file digests. Omitting `--train-with`
keeps the single-visit selection.

For a separate CPU observation, use a stock installation in a fresh Chromium
browser. Keep the site hash and the Linux CPU allocation with the output.

```sh
FIREFOX_RENDERER_CPU=1 node aot/test/firefox-start.mjs 1 stock
```

Each `cpuPhase` row covers the dock click through the first observed toolbar.
`rendererCpuMs` sums host CPU time across the threads of all renderer processes
in this browser. This includes the guest worker and the page. Several threads
can run at once. The total can exceed the wall time. A change in the renderer
process set gives a null total. The two offset ranges bound each counter read
relative to its paint or click clock. The CPU count cannot assign time to one
guest function. Use the separate instruction profile for guest code coverage.
The stock score and paired comparison commands turn this observation off.

For a Linux diagnostic in a private cgroup v2 box, set
`FIREFOX_BOX_CPU=1`. The runner reads cpu.stat and cpu.pressure between
the two browser clock reads of each renderer sample. Each cpuPhase row
includes the whole box's CPU use, throttle time, throttled period count
and CPU pressure (some). Time counters use microseconds. Pressure counts
time when at least one runnable task waits for a CPU. Throttle time can
include several CPUs. These counters overlap. They cannot give the
exclusive wait of the Firefox process. A kernel without cpu.pressure reports
a null pressure value. The quota counters remain available. The scored runs
disable this probe.

The diagnostic worker measures successful decompressions of compressed
writable-disk blocks. Run `python3 aot/test/firefox-costs.py LOG --view unpack`
to see call counts, input bytes, output bytes and elapsed time. EROFS and
archive work inside the guest is outside this counter.

For the three-visit main stock control, put `# CPUS=0.50` or `# CPUS=1.0`
on the first line of the order. Print `cat /sys/fs/cgroup/cpu.max`. Set
`FIREFOX_CPU_PERCENT` to 50 or 100 and run
`sh aot/test/firefox-stock.sh linux 1`. Check both CPU observations
and the final exit status.
Use `firefox_baseline.py --visits 3` with the same build, release, base pack
and expected CPU percentage to check the returned main log. The default
verifies nine visits.

To inspect the guest processes, run
`FIREFOX_GUEST_CPU=1 node aot/test/firefox-start.mjs 1 stock`.
Each scan reads CPU ticks for live executables in the Firefox installation.
The page clock brackets each guest scan. The toolbar and page scans follow
their respective paint observations. Use the focused PID from the launch
row and the process start tick to identify the window process. User and
system ticks belong to that process. The two waited counts belong to
children it reaped. Lead thread ticks come from its own task record
just before the process read. A short-lived process can exit between scans.
Use a separate ordinary visit for launch times.

On Linux, set `FIREFOX_WORKER_SCHED=1` for a separate diagnostic with
`node aot/test/firefox-start.mjs 1 stock`. Before the click, the test makes a unique performance mark in the VM
worker. Chromium reports the process and thread that made the mark.
Tracing stops before the first counter read. The test keeps the same Linux `schedstat` file open
until it reads the second sample at the toolbar. The `workerSched` row
gives the CPU time of that thread, its recorded run queue delay and its
number of time slices. See the two clock bounds on the same row. Time
asleep and time on other threads are outside these counters. The kernel
can account for CPU quota throttling separately. Keep the box counters
with the result. Use a separate run for the speed comparison.

Run `python3 aot/test/firefox-costs.py LOG --view scheduler` to read both
the toolbar and the page samples. Each row starts at the same dock click.
The last two columns give the maximum time between the counter reads and
the click or paint. Keep the raw CPU quota with the table. Use the runner
receipt to verify the machine and the completed visits.

The worker profile also reports `packLeafSamples` by pack digest. Each
count includes only samples whose innermost frame has that pack's asset
URL. A null count means Chromium did not identify the module by this URL.
A zero means that Chromium identified the module and no sample ended in it.
Calls from a pack into the kernel can have a kernel leaf.

For a separate diagnostic on the pinned public site, set
`FIREFOX_WORKER_PROFILE=1` and run `node aot/test/firefox-start.mjs 1 stock`.
Chromium samples the VM worker at a requested interval of 2 ms from before
the click until the first observed toolbar. The result gives the number of
samples with a Wasm frame named `z_erofs_zstd_decompress` on the stack,
including its callees. Chromium can use the kernel asset URL when it
compiles the module from a response. For an opaque Wasm URL, the reader
identifies the kernel by its `user_mode_loop` frame. An unidentified
kernel gives a null count. The result also lists the most frequent leaf
functions and counts samples with a leaf in the kernel module. That
module includes the CPU emulator.
The clock bounds include profiler setup and collection. Counts describe
the sampled stacks. Scheduling and profiler overhead prevent a conversion
to exact elapsed seconds. The scored runs disable worker profiling.

### Load the Firefox pack on a dock click in a test

Use a disposable copy of the verified public site. Add only
`c/DIGEST/firefox.wasm`, where DIGEST is the full SHA-256 of the pack.
Keep the public release manifest. Run
`python3 aot/test/firefox-compare.py SITE --trial click-pack --click-digest DIGEST --pairs 3`.
Both arms use the same site. The stock arm must make zero candidate requests.
The trial rejects an early fetch. The actual dock pointer event starts a
fetch with subresource integrity. The page checks the module ABI and sends
the pack to the running worker. It repeats this step on the first Firefox
click after Linux resumes in a new tab. The second launch uses the same
worker. The report records the delay to worker acknowledgement and verifies
that acknowledgement came before the first and resumed toolbars.
This tests a known Firefox launch. Other entry points need their own
signal before this method can serve as a product setting.

Use `FIREFOX_BOX_CPU=1 FIREFOX_WORKER_SCHED=1` for a separate Linux
diagnostic on the stock site. The probe checks that the benchmark, browser
and renderer processes share the measured cgroup. It also checks the VM
thread's cgroup at attachment. The cpuPhase row covers click to toolbar.
The cpuPagePhase row covers click to content, including the toolbar
interval. Both give the CPU quota at the sample boundaries, VM thread
execution, run queue delay and cgroup throttling. Use the sample offsets
to bound alignment with the visible paint. Throttling can overlap run
queue delay. When Linux supplies pressure totals, the box also reports
CPU and I/O stalls in microseconds. The some totals cover stalls of
one or more tasks. The full totals cover stalls of all non-idle tasks.
A missing counter has value null. These counters cover the entire box.
They can overlap each other and the VM counters. An asynchronous read
or a guest network wait can occur without host I/O pressure.
Compare the same launch phase on slow and fast installations.

To split three timed pairs across three measurement orders, run one pair
in each order. Pass `--pairs 1 --first-pair N` to
`aot/test/firefox-compare.py` with N set to 1, 2 and 3. Pair 2 starts
with the extra setting. Keep the two identity rows and the individual
toolbar rows. Check the identities and CPU limits across all three orders
before taking medians.

For each numbered order, put the CPU share in its first command line.
Print `cat /sys/fs/cgroup/cpu.max` before the first effective CPU check
and after the last one. Keep the pair identities, both paint summaries,
the cost table, the numbered toolbar table and the final runner status.
Each toolbar median and paired difference must agree with its numbered row.
Use the expected pack and stock release digests from the test inputs.

```sh
python3 aot/test/firefox_pair_gate.py "$PACK_SHA256" "$STOCK_RELEASE" \
  "$HALF_1" "$HALF_2" "$HALF_3" "$FULL_1" "$FULL_2" "$FULL_3"
```

The reader requires three numbered pairs at each share on the same
commit, browser and releases. The control must have zero candidate
requests and bytes. At each share, the first toolbar median must fall
by at least one third. The second and resumed toolbar medians must stay
at or below the control. The command exits 0 when all six time checks
pass, 1 for a missed time target and 2 for invalid evidence.

Add `--costs` for the catalogue. At each CPU share the reader reports the
stock median, trial median and median of the three paired differences.
Site bytes count data sent by the site. Tab memory is the browser process
total above the empty browser. The paint memory samples follow page
content. Disk space after installation needs a separate measurement.
