#!/usr/bin/env node
// SPDX-License-Identifier: 0BSD
// Prove that the harness itself is correct.
//
//   node selftest.mjs unit              known numbers, and a target with a
//                                       known speed; some seconds, no root
//   node selftest.mjs slowdisk          slowdisk.sh cleans up after each fault
//   node selftest.mjs live TARGET [N]   on a real target: A against A shows no
//                                       difference, and 20% more work shows one.
//                                       Writes $BENCH_WORK/noise-TARGET-PROFILE.json
//                                       for report.mjs --noise.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compare, detectable, median, quantile, random, rankTest, ratio, selfNoise } from "./lib/stats.mjs";
import { now, run, sleep } from "./lib/host.mjs";
import { lockFile } from "./lib/system.mjs";
import { report } from "./report.mjs";
import { WORK, session } from "./run.mjs";
import { Fake } from "./targets/fake.mjs";

const SLOWDISK = fileURLToPath(new URL("slowdisk.sh", import.meta.url));
let passed = 0;
const test = async (name, f) => {
	await f();
	passed++;
	console.log(`ok    ${name}`);
};
const values = (records, target, id) => records.filter((r) => r.target.name === target).flatMap((r) => r.samples).filter((s) => s.id === id && !s.failed && !s.discarded).map((s) => s.value);

async function unit() {
	await test("median and quartiles of known lists", () => {
		assert.equal(median([3, 1, 2]), 2);
		assert.equal(median([4, 1, 2, 3]), 2.5);
		assert.equal(quantile([1, 2, 3, 4, 5], 0.25), 2);
		assert.equal(quantile([0, 10], 0.75), 7.5);
	});
	await test("the rank test gives the exact values of the tables", () => {
		assert.ok(Math.abs(rankTest([1, 2, 3], [4, 5, 6]) - 0.1) < 1e-12); // 2 / C(6,3)
		assert.ok(Math.abs(rankTest([1, 2, 3, 4, 5, 6, 7], [8, 9, 10, 11, 12, 13, 14]) - 2 / 3432) < 1e-12);
		assert.equal(rankTest([1, 1, 1], [1, 1, 1]), 1);
	});
	await test("the interval of a ratio contains the ratio", () => {
		const r = ratio([10, 11, 12, 10, 11], [20, 22, 24, 21, 22]);
		assert.ok(r.low <= r.ratio && r.ratio <= r.high && Math.abs(r.ratio - 2) < 0.01);
	});
	await test("compare: false alarms below 5%, 20% is found with a spread of 5%", () => {
		const next = random(42);
		const draw = (m) => Array.from({ length: 7 }, () => m * (1 + 0.05 * (next() + next() + next() - 1.5)));
		let alarms = 0;
		let found = 0;
		for (let i = 0; i < 300; i++) {
			alarms += compare(draw(1), draw(1), { noise: 0, resamples: 300 }).verdict !== "same";
			found += compare(draw(1), draw(1.2), { noise: 0.05, resamples: 300 }).verdict === "higher";
		}
		assert.ok(alarms < 15, `${alarms} false alarms in 300`);
		assert.ok(found > 297, `found ${found} of 300`);
	});
	await test("the smallest difference grows with the spread", () => {
		assert.ok(detectable([100, 100.1, 99.9, 100, 100.2, 99.8, 100]) <= 0.02);
		assert.ok(detectable([100, 130, 80, 100, 120, 70, 110]) >= 0.3);
	});

	const out = mkdtempSync(join(tmpdir(), "podos-bench-test-"));
	const go = (targets, more = {}) => {
		Fake.reset();
		return session({ targets, checks: "fake", out, lock: join(out, "lock"), ...more }, () => {});
	};
	try {
		await test("a planted 20% is found, and A against A is the same", async () => {
			const { records } = await go("fake-x?seed=1,fake-x?seed=2,fake-x?seed=3&work=1.2");
			for (const id of ["fake-a", "fake-b", "fake-c"]) {
				const a = values(records, "fake-x?seed=1", id);
				assert.equal(compare(a, values(records, "fake-x?seed=2", id)).verdict, "same");
				const slow = compare(a, values(records, "fake-x?seed=3&work=1.2", id));
				assert.equal(slow.verdict, "higher");
				assert.ok(Math.abs(slow.ratio - 1.2) < 0.03);
			}
			assert.match(report(records), /higher/);
		});
		await test("the targets run in the order ABBA", async () => {
			const { records } = await go("fake-x,fake-y", { repeats: "4" });
			assert.equal(records.map((r) => r.target.distro).join(""), "xyyxxyyx");
		});
		await test("a false output never enters the statistics", async () => {
			const { records } = await go("fake-x,fake-x?wrong=1", { repeats: "3" });
			assert.equal(values(records, "fake-x?wrong=1", "fake-a").length, 0);
			assert.equal(records.flatMap((r) => r.samples).filter((s) => s.failed).length, 9);
			assert.match(report(records), /False output/);
		});
		await test("a sample with steal is discarded and a new run replaces it", async () => {
			const { records } = await go("fake-x?steal=2", { repeats: "5" });
			assert.equal(records.length, 7);
			assert.equal(records.flatMap((r) => r.samples).filter((s) => s.discarded).length, 6);
			assert.equal(values(records, "fake-x?steal=2", "fake-a").length, 5);
		});
		await test("steal that never ends stops after the extra runs, and the report says so", async () => {
			const { records } = await go("fake-x?steal=99", { repeats: "2", "max-extra": "3" });
			assert.equal(records.length, 5);
			assert.match(report(records), /none good \(0 false, 5 discarded\)/);
		});
		await test("a stub, an unknown check and a double name are refused", async () => {
			await assert.rejects(go("fake-x", { checks: "durability" }), /is a stub/);
			await assert.rejects(go("fake-x", { checks: "nothing" }), /unknown check/);
			await assert.rejects(go("fake-x,fake-x"), /same name/);
		});
		await test("the lock excludes a second holder and ends with its owner", async () => {
			const file = join(out, "lock2");
			const a = await lockFile(file);
			let second = null;
			const waiting = lockFile(file).then((b) => (second = b));
			await sleep(300);
			assert.equal(second, null);
			await a.release();
			await waiting;
			assert.ok(second.waitedMs > 250);
			await second.release();
		});
	} finally {
		rmSync(out, { recursive: true, force: true });
	}
}

async function slowdisk() {
	const env = { ...process.env, BENCH_WORK: WORK };
	const call = (args, more = {}) => run(SLOWDISK, args, { env: { ...env, ...more } }).then((r) => ({ code: 0, ...r }), (e) => ({ code: e.code, stdout: e.stdout, stderr: e.stderr }));
	const clean = async () => {
		const s = await call(["status"]);
		assert.equal(s.code, 0, s.stdout);
	};
	const small = ["--disk", "256M", "--swap", "64M"];
	await clean();
	for (let n = 1; n <= 8; n++)
		await test(`a fault after step ${n} leaves nothing`, async () => {
			const r = await call(["up", ...small], { SLOWDISK_FAIL_AT: String(n) });
			assert.equal(r.code, 1, r.stderr);
			assert.match(r.stderr, /planted fault/);
			await clean();
		});
	await test("a command that fails gives its exit code and leaves nothing", async () => {
		assert.equal((await call(["run", ...small, "--", "sh", "-c", "exit 7"])).code, 7);
		await clean();
	});
	await test("a read takes about 8 ms, and the disk has the swap", async () => {
		const script = `swapon --show=NAME,PRIO --noheadings; dd if=/dev/zero of=$BENCH_SLOW_DIR/f bs=1M count=16 conv=fsync 2>/dev/null; python3 -I -c '
import os, sys, mmap, time
fd = os.open(sys.argv[1], os.O_RDONLY | os.O_DIRECT); b = mmap.mmap(-1, 4096); t = time.monotonic()
for i in range(50): os.preadv(fd, [b], i * 65536)
print("MS", (time.monotonic() - t) * 20)' $BENCH_SLOW_DIR/f`;
		const r = await call(["run", ...small, "--", "bash", "-c", script]);
		const ms = Number(/MS (\S+)/.exec(r.stdout)?.[1]);
		assert.ok(ms > 7.5 && ms < 14, `${ms} ms\n${r.stderr}`);
		assert.match(r.stdout, /dm-\d+ +1000/);
		await clean();
	});
	await test("a process that still uses the disk does not stop the clean-up", async () => {
		const r = await call(["run", ...small, "--", "sh", "-c", 'sudo setsid sh -c "exec 9>$BENCH_SLOW_DIR/open; exec sleep 30" >/dev/null 2>&1 & sleep 1']);
		assert.equal(r.code, 0, r.stderr);
		await clean();
	});
	for (const signal of ["SIGTERM", "SIGKILL"])
		await test(`${signal} during a command: ${signal === "SIGTERM" ? "nothing stays" : "the next down removes the remains"}`, async () => {
			// The command writes its PID, so the test stops this process and no other.
			const pidFile = join(WORK, "selftest.pid");
			const child = spawn(SLOWDISK, ["run", ...small, "--", "sh", "-c", 'echo $$ >"$1"; exec sleep 20', "sh", pidFile], { env, stdio: "ignore" });
			const ended = new Promise((done) => child.once("exit", done));
			for (let i = 0; i < 100 && !existsSync(pidFile); i++) await sleep(100);
			await sleep(300);
			child.kill(signal);
			await ended;
			if (signal === "SIGKILL") {
				assert.equal((await call(["status"])).code, 1);
				process.kill(Number(readFileSync(pidFile, "utf8")));
				assert.equal((await call(["down"])).code, 0);
			}
			rmSync(pidFile);
			await clean();
		});
}

/** The checks whose work the plant can scale by 20%. */
const PLANTED = ["coremark", "shell-loop", "storm", "sys-getppid", "sys-read", "sys-open", "sys-fault", "sys-pipe", "sys-fork", "sys-exec"];

async function live(target, repeats = "7") {
	const profile = process.env.BENCH_PROFILE ?? "P0";
	const join1 = target.includes("?") ? "&" : "?";
	const again = `${target}${join1}as=again`;
	const slow = `${target}${join1}work=1.2`;
	const t0 = now();
	const { out, records } = await session({ targets: [target, again, slow].join(","), profile, repeats, checks: "python,syscalls,storm,coremark,shell,sqlite,files", "steal-max": process.env.BENCH_STEAL_MAX ?? "1" });
	writeFileSync(join(out, "report.md"), report(records));
	const noise = {};
	const faults = [];
	console.log("| check | A again / A | verdict | noise of A against A (95%) | 20% more work / A | verdict |\n| --- | --- | --- | --- | --- | --- |");
	for (const id of [...new Set(records.flatMap((r) => r.samples).map((s) => s.id))].filter((i) => i !== "boot-prepared" && i !== "command")) {
		const [a, b, c] = [target, again, slow].map((t) => values(records, t, id));
		if (Math.min(a.length, b.length) < 5) {
			faults.push(`${id}: too few good samples`);
			continue;
		}
		const same = compare(a, b);
		const pool = [...a, ...b];
		noise[id] = Math.max(Math.abs(same.ratio - 1), selfNoise(pool, a.length));
		const planted = PLANTED.includes(id) ? compare(a, c) : null;
		if (same.verdict !== "same") faults.push(`${id}: A against A shows ${same.ratio.toFixed(3)}`);
		if (planted && (planted.verdict !== "higher" || Math.abs(planted.ratio - 1.2) > Math.max(0.06, noise[id]))) faults.push(`${id}: the plant shows ${planted.ratio.toFixed(3)}, ${planted.verdict}`);
		console.log(`| ${id} | ${same.ratio.toFixed(3)} [${same.low.toFixed(3)}, ${same.high.toFixed(3)}] | ${same.verdict} | ${(noise[id] * 100).toFixed(1)}% | ${planted ? `${planted.ratio.toFixed(3)} [${planted.low.toFixed(3)}, ${planted.high.toFixed(3)}] | ${planted.verdict}` : "- | -"} |`);
	}
	const file = join(WORK, `noise-${target.replace(/[^a-z0-9.=-]+/gi, "_")}-${profile}.json`);
	writeFileSync(file, `${JSON.stringify(noise, null, 1)}\n`);
	console.log(`\n${records.length} runs in ${((now() - t0) / 60_000).toFixed(1)} min. Results: ${out}. Noise: ${file}`);
	for (const f of faults) console.log(`FAIL  ${f}`);
	return faults.length ? 1 : 0;
}

const [what, ...rest] = process.argv.slice(2);
if (what === "unit" || what === "slowdisk") {
	await (what === "unit" ? unit() : slowdisk());
	console.log(`selftest ${what}: ${passed} passed`);
} else if (what === "live" && rest[0]) process.exitCode = await live(...rest);
else {
	console.error("usage: node selftest.mjs unit | slowdisk | live TARGET [N]");
	process.exitCode = 64;
}
