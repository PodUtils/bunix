// SPDX-License-Identifier: 0BSD
// The checks, in the order of a run. A check gets a context (lib/runner.mjs):
//
//   c.exec(cmd)               run a command that is not timed
//   c.timed(id, cmd, opts)    run a command, check its output, record a sample
//   c.record(id, fields)      record a sample that is not the time of a command
//   c.work                    the factor of the planted fault, normally 1
//
// The sizes are fixed. A size change makes old results useless, so change the
// name of the check with it.
import { now } from "../lib/host.mjs";
import { compiler } from "./compiler.mjs";
import { files, sqlite } from "./disk.mjs";
import { fake } from "./fake.mjs";
import { idle, memoryPrompt, memoryUsed, release } from "./resources.mjs";
import { STUBS } from "./stubs.mjs";
import { unseen } from "./unseen.mjs";
import { work } from "./work.mjs";

const B = "/root/bench";
const count = (c, n) => Math.round(n * c.work);

/** Cold code: the first run in a new boot, then later runs. */
async function python(c) {
	const cmd = `python3 -c 'import json, ssl, asyncio; print(json.dumps([ssl.OPENSSL_VERSION[:9], asyncio.run(asyncio.sleep(0, 42))]))'`;
	// The answer is known, so no native output is necessary. Two images can have
	// different builds of OpenSSL 3, and that is not a fault.
	const known = { self: true, check: (s) => s === '["OpenSSL 3", 42]\n' };
	await c.timed("python-first", cmd, known);
	await c.exec(cmd);
	await c.timed("python-later", cmd, known);
}

/**
 * From the start of the visit until a person has the answer of a first real
 * command, given at once at the prompt. The browser is there already. A build
 * that starts fast, but loads or compiles more behind the prompt, pays here.
 */
async function firstJob(c, start) {
	const r = await c.exec("python3 -c 'import json, random; print(json.dumps(sorted(x * x % 97 for x in range(97))[:5]))'");
	const value = now() - start;
	await c.record("first-job", { unit: "ms", value, job: r.ms, failed: r.stdout === "[0, 1, 1, 2, 2]\n" ? undefined : `false output: ${r.stdout.slice(0, 200)}` });
}

/** The cost of one operation. The start cost of the program is subtracted. */
async function syscalls(c) {
	await c.exec(`${B}/ubench null 0`);
	const base = [];
	for (let i = 0; i < 5; i++) base.push((await c.exec(`${B}/ubench null 0`)).ms);
	base.sort((a, b) => a - b);
	await c.record("command", { value: base[2], unit: "ms" });
	const sizes = { getppid: 3_000_000, read: 3_000_000, open: 300_000, fault: 400_000, pipe: 60_000, fork: 4_000, exec: 1_500 };
	for (const [op, n] of Object.entries(sizes))
		await c.timed(`sys-${op}`, `${B}/ubench ${op} ${count(c, n)}`, { unit: n > 1e5 ? "ns" : "us", value: (ms) => ((ms - base[2]) * (n > 1e5 ? 1e6 : 1e3)) / n });
}

/** The published values for the seeds 0, 0, 0x66 and 2000 bytes. */
const CRC = { list: "0xe714", matrix: "0x1fd7", state: "0x8e3a" };

async function coremark(c) {
	const n = count(c, 12_000);
	await c.exec(`cat ${B}/coremark >/dev/null`);
	await c.timed("coremark", `${B}/coremark 0x0 0x0 0x66 ${n} 7 1 2000`, {
		// The program also prints times from the guest clock. They are not used.
		out: (s) => s.split("\n").filter((l) => /^\[0\]crc|^seedcrc|^Iterations  /.test(l)).join("\n"),
		check: (s) => Object.entries(CRC).every(([k, v]) => new RegExp(`crc${k}\\s*: ${v}`).test(s)) && new RegExp(`^Iterations\\s*: ${n}$`, "m").test(s),
		extra: (ms) => ({ iterationsPerSecond: (n * 1000) / ms }),
	});
}

/**
 * The programs of the distribution, on inputs with a known hash. The inputs are
 * in the page cache of the guest: the check "files" measures the disk.
 */
async function shell(c) {
	const n = count(c, 300_000);
	await c.exec(`cat ${B}/lines.txt ${B}/data.txt ${B}/zip.txt >/dev/null; find ${B}/tree | wc -l; sha256sum </dev/null; sort </dev/null; gzip </dev/null | wc -c`);
	await c.timed("shell-loop", `i=0; while [ $i -lt ${n} ]; do i=$((i+1)); done; echo $i`, { check: (s) => s === `${n}\n` });
	await c.timed("sort", `sort ${B}/lines.txt >/tmp/sorted`, { verify: "sha256sum </tmp/sorted; rm /tmp/sorted" });
	await c.timed("sha256sum", `sha256sum <${B}/data.txt`, { out: (s) => s.slice(0, 64) });
	await c.timed("gzip", `gzip -c ${B}/zip.txt >/tmp/z.gz`, { verify: "gzip -dc /tmp/z.gz | sha256sum; rm /tmp/z.gz" });
	await c.timed("fs-walk", `for i in 1 2 3 4 5; do find ${B}/tree | wc -l; done`);
}

/**
 * The workloads of podvm (experiments 504 and 516), with the same commands, so
 * that the ratios to qemu-user compare with its record. podvm reads the uptime
 * in the guest; this harness uses its own clock.
 */
async function storm(c) {
	const n = count(c, 200);
	await c.timed("storm", `i=0; while [ $i -lt ${n} ]; do sh -c 'test -d / && uname >/dev/null' || exit 9; i=$((i+1)); done; echo $i`, { check: (s) => s === `${n}\n` });
}

async function cc(c) {
	if (c.target.distro !== "alpinecc") throw new Error("the check cc needs the system alpinecc (tools/setup.sh alpinecc)");
	const src = `cd ${B}/build17`;
	await c.exec(`${src} && make -s clean && gcc -O2 -c test.c -o /tmp/warm.o`);
	await c.timed("cc3", `${src} && for i in 1 2 3; do gcc -O2 -c m$i.c -o /tmp/c3-$i.o || exit 9; done; echo compiled`);
	await c.timed("build17", `${src} && make -s -j4 >/dev/null && ./t && ./app`, { check: (s) => s.startsWith("test ok\n"), timeoutMs: 600_000 });
}

export const CHECKS = {
	boot: { title: "boot to an answered command", browserOnly: true, visits: true },
	memory: { title: "memory at the prompt", run: memoryPrompt, needsBlank: true },
	idle: { title: "CPU use at the prompt", run: idle, needsBlank: true, browserOnly: true },
	python: { title: "cold code", run: python, reference: true },
	syscalls: { title: "system calls and processes", run: syscalls, reference: true },
	storm: { title: "200 short shells (podvm)", run: storm, reference: true },
	coremark: { title: "integer compute", run: coremark, reference: true },
	shell: { title: "programs of the distribution", run: shell, reference: true },
	sqlite: { title: "SQLite", run: sqlite, reference: true },
	files: { title: "file I/O", run: files, reference: true },
	release: { title: "memory that comes back", run: release, browserOnly: true, ownBoot: true },
	cc: { title: "C builds (podvm); long, needs alpinecc", run: cc, reference: true, optional: true },
	work: { title: "jobs at a terminal; long, needs debianwork", run: work, reference: true, optional: true },
	unseen: { title: "jobs that no pack was made from; needs debianwork", run: unseen, optional: true },
	compiler: { title: "cc1 and its memory; needs debianwork", run: compiler, needsBlank: true, optional: true },
	used: { title: "memory after the other checks", run: memoryUsed, browserOnly: true },
	firstjob: { title: "start and a first real command", run: firstJob, browserOnly: true, ownBoot: true },
	fake: { title: "self-test", run: fake, reference: true, hidden: true },
	...STUBS,
};

export function selectChecks(text) {
	const names = text ? text.split(",") : Object.keys(CHECKS).filter((k) => !CHECKS[k].hidden && !CHECKS[k].stub && !CHECKS[k].optional);
	for (const n of names) if (!CHECKS[n]) throw new Error(`unknown check ${n} (checks: ${Object.keys(CHECKS).join(", ")})`);
	return Object.keys(CHECKS).filter((k) => names.includes(k)); // always the same order
}
