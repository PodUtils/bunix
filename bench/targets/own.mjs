// SPDX-License-Identifier: 0BSD
// The hook for our own runtime.
//
// The runtime uses the SDK interface of unkernel: web.mjs exports
// createKernel(), and the kernel has exec(), stats(), onOutput() and exited.
// Then no code is necessary here:
//
//   1. Put the built SDK in $BENCH_WORK/dist/own (web.mjs, unkernel.wasm and
//      the files that they load).
//   2. Run: node run.mjs --targets own-alpine,unkernel-alpine,native-alpine
//
// A build with packs has them in dist/own/packs/*.wasm; ?packs=none leaves
// them out. With dist/own/packs/packs.json the SDK gets the packs itself, and
// the harness only tests that they were in use. Options of the name select
// another build: own-alpine?dist=/abs/path, ?kernel=FILE (a kernel file in
// dist), ?image=/abs/image.erofs, ?cpus=N, ?mem=MIB. To compare two builds, use
// two directories:
//   --targets own-alpine?dist=old,own-alpine?dist=new
//
// A runtime with another interface: change page/main.mjs (boot, exec, stats,
// shutdown), or write a class with the methods in index.mjs. Keep these rules,
// or the numbers cannot be compared:
//   * the image, the tools disk and prepare.sh are the same for all targets;
//   * the root file system keeps its changes in OPFS, not in memory;
//   * exec() starts one new /bin/sh as root and returns its exit code;
//   * the page measures the time, not the guest.
import { Unkernel } from "./unkernel.mjs";

export class Own extends Unkernel {
	constructor(spec, env) {
		super({ dist: "own", ...spec }, env);
	}
}
