#!/usr/bin/env node
// SPDX-License-Identifier: 0BSD
// Visits to the web system in one browser profile, each in a new browser
// process: how long the pack takes to load, the boot, a shell loop, and the
// memory of all processes of the browser (PSS). From the second visit on the
// browser can take the pack's machine code from its cache.
//
//   visits.mjs --src DIR --bundle FILE --image FILE [--pack FILE] [--visits N] [--rest SECONDS]
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import path from "node:path";

// The hosts are those of web/test/system, with system.patch.
const lib = process.env.SYSTEM ? `${process.env.SYSTEM}/lib` : new URL("../../test/system/lib", import.meta.url).pathname;
const { Machine } = await import(`${lib}/machine.mjs`);
const { chromiumHost } = await import(`${lib}/chromium.mjs`);

const opt = { visits: "4", rest: "15", mem: "512" };
for (const a = process.argv.slice(2); a.length;) opt[a.shift().replace(/^--/, "")] = a.shift();
const cfg = {
	src: path.resolve(opt.src), bundle: path.resolve(opt.bundle), image: path.resolve(opt.image),
	workdir: mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "aot-visit-")),
	cmdline: readFileSync(opt.image.replace(/\.erofs$/, ".cmdline"), "utf8").trim(), cpus: 1, mem: Number(opt.mem),
	packs: opt.pack ? [path.resolve(opt.pack)] : [],
	imageSha256: createHash("sha256").update(readFileSync(opt.image)).digest("hex"),
	// The cache of machine code belongs to one address.
	port: 20000 + (process.pid % 20000), disks: [],
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Bytes of the browser's code cache on the disk. */
function codeCache(dir = cfg.workdir) {
	let n = 0;
	for (const e of readdirSync(dir, { withFileTypes: true })) {
		const p = path.join(dir, e.name);
		if (e.isDirectory()) n += codeCache(p);
		else if (p.includes("Code Cache")) n += statSync(p).size;
	}
	return n;
}
const loop = "i=0; while [ $i -lt 100000 ]; do i=$((i+1)); done; echo $i";
for (let v = 0; v <= Number(opt.visits); v++) {
	const host = await chromiumHost(cfg);
	const m = await Machine.start(host, { disk: "bench", late: true, packs: v ? undefined : [] });
	const row = { visit: v || "(makes the disk)", load: loadavg()[0].toFixed(1), state: await m.booted(), running: m.ready_ms };
	Object.assign(row, await m.port.marks());
	for (const k of ["loop1", "loop2"]) {
		const t = performance.now(), r = await m.sh(loop);
		row[k] = r.out === "100000" ? Math.round(performance.now() - t) : `wrong: ${r.out} ${r.err}`;
	}
	const s = await m.port.stats();
	Object.assign(row, { packMs: Math.round(s.packMs), minsns: Math.round(s.packs.insns / 1e6), errors: s.packs.errors, pssMiB: host.pss() });
	await sleep(v ? 1000 * Number(opt.rest) : 0);
	row.pssRestMiB = host.pss();
	await m.powerOff();
	await host.close();
	row.codeCacheMiB = +(codeCache() / 1048576).toFixed(1);
	if (!cfg.disks.length) cfg.disks.push("bench");
	console.log(JSON.stringify(row));
}
rmSync(cfg.workdir, { recursive: true, force: true });
