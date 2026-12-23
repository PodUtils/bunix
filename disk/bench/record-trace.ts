// SPDX-License-Identifier: 0BSD
// Records what an ext4 of a guest does to its disk during a real package
// installation: each write with its data, each flush and each discard, from
// a device that logs them (test/power/device.ts, Linux with sudo).
//
//   DEBOOTSTRAP=/path/to/unpacked/debootstrap node disk/bench/record-trace.ts OUT [WORKDIR]
//
// Phases: "base" (a minimal Ubuntu), "install" (packages, with the
// downloads), "remove" (the same packages go away, then fstrim).
//
// OUT.json has the phases and the requests [kind, block, blocks]; OUT.bin has
// the data of the writes, in the same order.

import { closeSync, mkdirSync, openSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { DISCARD, FLUSH, FUA, MARK, Recorder, WriteLog, clean, sudo } from "../test/power/device.ts";

/** Kinds of a request in the trace. */
export const WRITE = 0, FLUSHES = 1, DISCARDS = 2;

export interface Trace {
	size: number;
	/** The first request of each phase. */
	phases: { name: string; at: number }[];
	/** Three numbers for each request: kind, first block, blocks. */
	requests: number[];
}

/** The largest request of a guest: 512 KiB. */
const MOST = 128;
const SIZE = 3 * 2 ** 30;

const [out, dir = `${process.env.TMPDIR ?? "/tmp"}/record-trace`] = process.argv.slice(2);
if (!out || !process.env.DEBOOTSTRAP) throw new Error("usage: DEBOOTSTRAP=DIR record-trace.ts OUT [WORKDIR]");
mkdirSync(dir, { recursive: true });
clean(dir);

const rec = new Recorder(dir, "trace", SIZE), root = rec.mountPoint;
/** Run a script as root in its own mount and process namespaces. */
const run = (script: string): void => {
	const r = spawnSync("sudo", ["-n", "unshare", "--mount", "--pid", "--fork", "sh", "-e", "-c", script], { stdio: ["ignore", "ignore", "pipe"], encoding: "utf8" });
	if (r.status) throw new Error(`a step failed: ${r.stderr.slice(-2000)}`);
};
const inside = (cmd: string) => run(`mount -t proc proc '${root}/proc'; chroot '${root}' sh -e -c '${cmd}'; sync -f '${root}'`);
const apt = "DEBIAN_FRONTEND=noninteractive apt-get -q -y";

try {
	rec.start("noatime,commit=1,discard");
	rec.mark("base");
	run(`DEBOOTSTRAP_DIR='${process.env.DEBOOTSTRAP}/usr/share/debootstrap' sh '${process.env.DEBOOTSTRAP}/usr/sbin/debootstrap' --variant=minbase --components=main,universe jammy '${root}' http://archive.ubuntu.com/ubuntu
cp /etc/resolv.conf '${root}/etc/resolv.conf'; printf '#!/bin/sh\\nexit 101\\n' > '${root}/usr/sbin/policy-rc.d'; chmod +x '${root}/usr/sbin/policy-rc.d'; sync -f '${root}'`);
	rec.mark("install");
	inside(`${apt} update; ${apt} install --no-install-recommends python3 git gcc libc6-dev nodejs`);
	rec.mark("remove");
	inside(`${apt} purge python3 git gcc libc6-dev nodejs; ${apt} autoremove --purge; apt-get clean`);
	sudo("fstrim", root);
	rec.mark("end");
} finally {
	rec.end();
}

const log = new WriteLog(dir, SIZE), t: Trace = { size: SIZE, phases: [{ name: "format", at: 0 }], requests: [] };
const bin = openSync(`${out}.bin`, "w"), push = (kind: number, block: number, blocks: number) => { t.requests.push(kind, block, blocks); };
let last = -1;
const flush = () => { if (last !== FLUSHES) push(last = FLUSHES, 0, 0); };
for (const e of log.entries) {
	if (e.flags & MARK) {
		if (e.mark) t.phases.push({ name: e.mark, at: t.requests.length / 3 });
		continue;
	}
	// A guest device without FUA gets a flush before and a flush after such a write.
	if (e.flags & FLUSH) flush();
	if (e.count) {
		const block = e.sector / 8, blocks = e.count / 8;
		if (block % 1 || blocks % 1) throw new Error(`a request is not in whole blocks: sector ${e.sector}, ${e.count} sectors`);
		if (e.flags & DISCARD) push(last = DISCARDS, block, blocks);
		else {
			const data = log.data(e);
			writeSync(bin, data, 0, data.length);
			for (let i = 0; i < blocks; i += MOST) push(last = WRITE, block + i, Math.min(MOST, blocks - i));
		}
	}
	if (e.flags & FUA) flush();
}
closeSync(bin);
log.close();
writeFileSync(`${out}.json`, JSON.stringify(t));
rmSync(dir, { recursive: true, force: true });
for (const [i, p] of t.phases.entries()) {
	const to = t.phases[i + 1]?.at ?? t.requests.length / 3, n = [0, 0, 0], blocks = [0, 0, 0];
	for (let k = p.at; k < to; k++) {
		n[t.requests[3 * k]!]!++;
		blocks[t.requests[3 * k]!]! += t.requests[3 * k + 2]!;
	}
	console.log(`${p.name}: ${n[WRITE]} writes (${(blocks[WRITE]! / 256).toFixed(1)} MiB), ${n[FLUSHES]} flushes, ${n[DISCARDS]} discards (${(blocks[DISCARDS]! / 256).toFixed(1)} MiB)`);
}
