#!/usr/bin/env node
// SPDX-License-Identifier: 0BSD
// Prove that the harness itself is correct.
//
//   node selftest.mjs unit              known numbers, and a target with a
//                                       known speed; some seconds, no root
//   node selftest.mjs slowdisk          slowdisk.sh cleans up after each fault
//   node selftest.mjs host               the limits, the counters and the clean-up
//                                       of the module for this system
//   node selftest.mjs live TARGET [N]   on a real target: A against A shows no
//                                       difference, and 20% more work shows one.
//                                       Writes $BENCH_WORK/noise-TARGET-PROFILE.json
//                                       for report.mjs --noise.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compare, detectable, median, quantile, random, rankTest, ratio, selfNoise } from "./lib/stats.mjs";
import { now, run, sleep } from "./lib/host.mjs";
import { Line } from "./lib/line.mjs";
import { Group, cleanUp, dropCache, lockFile, watch } from "./lib/system.mjs";
import { selfTimes } from "./profile.mjs";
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

	await test("the profile gives each moment to the innermost program", () => {
		const log = ["@make 0 0 0 0 -", "x86_64-linux-gnu-gcc-14 1 9 0 0 a.c", "cc1 2 6 0 0 a.c", "as 6 8 0 0 -", "@make test 10 10 0 0 -", "dash 11 12 0 0 -", "@end 13 13 0 0 -"];
		const r = selfTimes(log.join("\n"));
		assert.deepEqual(r.phases, { make: 10, "make test": 3 });
		assert.deepEqual(r.programs, { "(the script)": { seconds: 4, runs: 0 }, gcc: { seconds: 2, runs: 1 }, cc1: { seconds: 4, runs: 1 }, as: { seconds: 2, runs: 1 }, sh: { seconds: 1, runs: 1 } });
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

/** What the numbers of a group mean, on the system of this host. */
/** Through a line of 20 Mbit/s and 40 ms: ms for the CONNECT, for one byte and back, and for 5 MB. */
async function throughLine(options) {
	const size = 5_000_000;
	const server = createServer((s) => s.on("data", (d) => s.write(d[0] === 1 ? d : Buffer.alloc(size))).on("error", () => {}));
	await new Promise((done) => server.listen(0, "127.0.0.1", done));
	const line = await new Line(options).open();
	const s = connect({ host: "127.0.0.1", port: Number(line.flag.split(":").at(-1)), noDelay: true });
	const get = (n) => new Promise((done) => {
		let left = n;
		const on = (d) => (left -= d.length) <= 0 && (s.off("data", on), done());
		s.on("data", on);
	});
	const time = async (send, n) => {
		const t0 = now();
		const all = get(n);
		s.write(send);
		await all;
		return now() - t0;
	};
	const connected = await time(`CONNECT 127.0.0.1:${server.address().port} HTTP/1.1\r\n\r\n`, 19);
	const trips = [];
	for (let i = 0; i < 9; i++) trips.push(await time(Buffer.from([1]), 1));
	const load = await time(Buffer.from([2]), size);
	const bytes = line.bytes()["127.0.0.1"];
	s.destroy();
	await line.close();
	server.close();
	return { connected, trip: median(trips), load, bytes: bytes - 9 - size };
}

async function host() {
	await test("the network line: 40 ms for a round trip, 20 Mbit/s, and each byte is counted", async () => {
		const r = await throughLine({ mbit: 20, rttMs: 40 });
		assert.ok(r.connected >= 39 && r.connected < 60, `connected in ${r.connected} ms`);
		assert.ok(r.trip >= 39 && r.trip < 58, `round trip ${r.trip} ms`);
		assert.ok(r.load > 2000 && r.load < 2150, `5 MB in ${r.load} ms, not about 2040`);
		assert.equal(r.bytes, 0);
		const free = await throughLine({});
		assert.ok(free.trip < 3 && free.load < 300, `no limit: ${free.trip} and ${free.load} ms`);
		console.log(`      line: connect ${r.connected.toFixed(1)}, trip ${r.trip.toFixed(1)}, 5 MB ${r.load.toFixed(0)} ms; no limit: trip ${free.trip.toFixed(2)}, 5 MB ${free.load.toFixed(0)} ms`);
	});
	const start = async (code, profile = { cpus: null }) => {
		const g = new Group(profile);
		await g.start([process.execPath, "-e", code], { stdio: ["ignore", "ignore", "inherit"] });
		return g;
	};
	const burn = "const t = Date.now(); while (Date.now() - t < 1500);";
	await test("4 busy processes on a list of 2 CPUs use 2 CPUs", async () => {
		const g = await start(`for (let i = 0; i < 3; i++) require("child_process").spawn(process.execPath, ["-e", "for (;;);"], { stdio: "ignore" }); for (;;);`, { cpus: [0, 2] });
		await sleep(1000);
		const stop = await watch([0, 2], () => g.cpuUs());
		const a = await g.cpuUs();
		const t0 = now();
		await sleep(3000);
		const share = ((await g.cpuUs()) - a) / 1000 / (now() - t0);
		const noise = await stop();
		assert.equal(await g.stop(0), 4);
		assert.ok(share > 1.2 && share < 2.05, `${share} CPUs`);
		assert.ok(share + noise.foreignCpus < 2.1, `${share} + ${noise.foreignCpus} CPUs`);
	});
	await test("the CPU time contains processes that ended", async () => {
		const g = await start(`require("child_process").spawnSync(process.execPath, ["-e", ${JSON.stringify(burn)}]); setTimeout(() => {}, 20000);`);
		await sleep(4000);
		const s = (await g.cpuUs()) / 1e6;
		await g.stop(0);
		assert.ok(s > 1.0 && s < 2.2, `${s} s`);
	});
	await test("200 MiB of touched memory add 200 MiB to the footprint", async () => {
		const g = await start(`setTimeout(() => { globalThis.b = Buffer.alloc(200 << 20, 1); }, 3000); setTimeout(() => {}, 20000);`);
		await sleep(1500);
		const a = await g.usage();
		await sleep(4000);
		const b = await g.usage();
		await g.stop(0);
		const grown = (b.footprint - a.footprint) / 2 ** 20;
		assert.equal(b.processes, 1);
		assert.ok(grown > 195 && grown < 210, `${grown} MiB`);
	});
	const dir = join(WORK, "selftest");
	rmSync(dir, { recursive: true, force: true });
	mkdirSync(dir, { recursive: true });
	await test("a file whose cache is dropped is slower to read", async () => {
		const file = join(dir, "data");
		writeFileSync(file, Buffer.alloc(256 << 20, 7));
		const time = () => {
			const t0 = now();
			readFileSync(file);
			return now() - t0;
		};
		time();
		const cached = Math.min(time(), time(), time());
		await dropCache(dir);
		const cold = time();
		console.log(`      256 MiB: ${cached.toFixed(0)} ms in the cache, ${cold.toFixed(0)} ms after dropCache`);
		assert.ok(cold > 1.5 * cached);
	});
	if (process.platform === "win32")
		await test("a harness that is killed leaves no process", async () => {
			const file = join(dir, "pid");
			const code = `import { Group } from "./lib/system.mjs"; const g = new Group({ cpus: null });
				await g.start([process.execPath, "-e", "require('fs').writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 60000)", ${JSON.stringify(file)}], {});`;
			const child = spawn(process.execPath, ["--input-type=module", "-e", code], { cwd: fileURLToPath(new URL(".", import.meta.url)), stdio: "inherit" });
			for (let i = 0; i < 100 && !existsSync(file); i++) await sleep(100);
			await sleep(200);
			const pid = Number(readFileSync(file, "utf8"));
			process.kill(pid, 0);
			child.kill("SIGKILL");
			await sleep(1500);
			assert.throws(() => process.kill(pid, 0));
		});
	rmSync(dir, { recursive: true, force: true });
	await cleanUp();
}

/** The checks whose work the plant can scale by 20%. */
const PLANTED = ["coremark", "shell-loop", "storm", "sys-getppid", "sys-read", "sys-open", "sys-fault", "sys-pipe", "sys-fork", "sys-exec"];

async function live(target, repeats = "7") {
	const profile = process.env.BENCH_PROFILE ?? "P0";
	const join1 = target.includes("?") ? "&" : "?";
	const again = `${target}${join1}as=again`;
	const slow = `${target}${join1}work=1.2`;
	const t0 = now();
	const { out, records } = await session({ targets: [target, again, slow].join(","), profile, repeats, checks: "python,syscalls,storm,coremark,shell,sqlite,files", references: process.env.BENCH_REFERENCES, "steal-max": process.env.BENCH_STEAL_MAX ?? "1" });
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
const PARTS = { unit, slowdisk, host };
if (PARTS[what]) {
	await PARTS[what]();
	console.log(`selftest ${what}: ${passed} passed`);
} else if (what === "live" && rest[0]) process.exitCode = await live(...rest);
else {
	console.error("usage: node selftest.mjs unit | host | slowdisk | live TARGET [N]");
	process.exitCode = 64;
}
