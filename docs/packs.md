<!-- SPDX-License-Identifier: 0BSD -->
# Guest program packs

Use [the translator manual](../aot/README.md) to build a base pack or an
application pack. A pack identifies guest code by its page contents.
Verify it against the executable from the image or tools disk that will
use it.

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
LDAR, STLR, LDXR and STXR. Repeat the same workload with a matching SMP
pack when its code invalidation interface is available. A pass with the
JIT establishes the reference result only.
