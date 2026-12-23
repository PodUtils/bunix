// SPDX-License-Identifier: 0BSD
// Give-back while the guest changes its memory: a process tree that forks and
// writes to shared pages, a process that is stopped and continued, and memory
// that is filled and freed in odd sizes. Each program checks its own memory.
//
//	[BALLAST=MiB] node test/stress.ts [rounds] [page query]
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { Browser, WORK } from "./browser.ts";
import { serve } from "./serve.ts";

const rounds = Number(process.argv[2] ?? 12), query = process.argv[3] ?? "";
const COW = `
use strict; use IO::Handle;
# 16 MiB of pages that the children share with the parent until one writes.
# Each page holds its own number and the number of its last change.
my $n = 4096; my @gen = (0) x $n;
sub page { pack('NNNN', $_[0], $_[1], ~$_[0] & 0xffffffff, 0x5a5a0000) x 256 }
my $m = join '', map { page($_, 0) } 0 .. $n - 1;
sub change { my ($i, $g) = @_; $gen[$i] = $g; substr($m, $i * 4096, 4096) = page($i, $g) }
sub bad { my $b = 0; for my $i (0 .. $n - 1) { $b++ if substr($m, $i * 4096, 4096) ne page($i, $gen[$i]) } $b }
open my $log, '>>', '/run/s/cow' or die; $log->autoflush(1);
for (my $r = 1; !-e '/run/s/stop'; $r++) {
	my @kids;
	for my $k (1 .. 3) {
		my $pid = fork() // do { print $log "BAD fork $!\\n"; exit 1 };
		if (!$pid) {
			for (my $i = $k; $i < $n; $i += 5) { change($i, $r * 10 + $k); select undef, undef, undef, 0.005 if $i % 64 < 5 }
			my $b = bad(); print $log "BAD child $k: $b pages\\n" if $b;
			exit 0;
		}
		push @kids, $pid;
	}
	change(($r * 37 + $_) % $n, $r * 10) for 0 .. 99;
	for (@kids) { waitpid $_, 0; print $log "BAD exit $?\\n" if $? }
	my $b = bad(); print $log "BAD parent: $b pages\\n" if $b;
	print $log "ok $r\\n";
}
print $log "end\\n";
`;
const AGE = `
cd /run/s/age; i=0
while [ ! -e /run/s/stop ]; do
	i=$((i+1)); k=$((i % 23)); n=$(( (i * 7919) % 900 + 1 ))
	if [ -e f$k ]; then md5sum -c --status s$k || echo "BAD file $k" >>/run/s/aged; rm f$k; fi
	head -c $((n * 1021)) /dev/urandom >f$k; md5sum f$k >s$k
	echo "$i" >/run/s/count; sleep 0.03
done
echo end >>/run/s/aged
`;
rmSync(`${WORK}/stress`, { recursive: true, force: true });
const s = await serve(0, { "/": process.env.OUT!, "/img/": process.env.IMG! });
const b = await Browser.launch("stress");
const page = b.ctx.pages()[0]!;
const run = (c: string) => page.evaluate((c) => (window as never as { machine: { exec(s: string): Promise<{ stdout: string; stderr: string }> } }).machine.exec(c).then((r) => r.stdout + r.stderr), c);
const file = (path: string, text: string) => run(`echo ${Buffer.from(text).toString("base64")} | base64 -d >${path}`);
try {
	await page.goto(`http://127.0.0.1:${s.port}/index.html?mem=384${query}`);
	await page.waitForFunction("window.failed || (window.machine && window.machine.state === 'running')", null, { timeout: 60_000 });
	assert.equal(await page.evaluate("window.failed"), undefined);
	await run("mkdir -p /run/s/age; mount -t tmpfs -o size=64M none /run/s/age");
	// Ballast, so that the guest swaps: files that are read back at the end.
	const ballast = Number(process.env.BALLAST ?? 0);
	const fill = `cd / && find /usr -xdev -type f | LC_ALL=C sort | tr '\\n' '\\0' | xargs -0 cat 2>/dev/null | head -c ${ballast * 1048576}`;
	const want = ballast ? await run(`mkdir -p /run/b; mount -t tmpfs -o size=1G none /run/b; ${fill} >/run/b/f; ${fill} | cksum`) : "";
	await file("/run/s/cow.pl", COW);
	await file("/run/s/age.sh", AGE);
	await run("cd /run/s; (perl cow.pl >cow.err 2>&1 &) ; (sh age.sh >age.err 2>&1 &); (sh -c 'i=0; while :; do i=$((i+1)); echo $i >/run/s/tick; sleep 0.02; done' >/dev/null 2>&1 & echo $! >/run/s/pid)");
	// Wait for the first complete fork round before the first stop.
	assert.equal(await run("for i in $(seq 300); do grep -q '^ok ' /run/s/cow 2>/dev/null && echo ready && break; sleep 0.1; done; cat /run/s/cow.err"), "ready\n");
	let last = 0;
	for (let i = 0; i < rounds; i++) {
		await new Promise((r) => setTimeout(r, 400 + (i * 373) % 900));
		if (i % 3 === 0) {
			// This kernel cannot save a stopped program: a clear and fast "no", and the guest runs on.
			const stopped = await run("p=$(cat /run/s/pid); kill -STOP $p || exit 1; for i in $(seq 50); do grep -q '^State:.*T (stopped)' /proc/$p/status && { echo stopped; break; }; sleep 0.02; done");
			assert.equal(stopped, "stopped\n", "the guest confirmed the stop");
			const held = (await run("sleep 0.1; cat /run/s/tick")).trim();
			const t0 = performance.now();
			const fault = await page.evaluate<{ code: string; detail: string } | null, void>("machine.compact().then(() => null, (e) => ({ code: e.code, detail: e.detail }))");
			assert.equal(fault?.code, "task-stopped");
			assert.match(fault.detail, /sh\[\d+\]/);
			assert.ok(performance.now() - t0 < 1500, "a fast answer");
			assert.equal(await page.evaluate("machine.state"), "running");
			assert.equal((await run("sleep 0.2; cat /run/s/tick")).trim(), held);
			await run("kill -CONT $(cat /run/s/pid)");
			assert.ok(Number(await run("sleep 0.3; cat /run/s/tick")) > Number(held), "it continues");
		}
		if (i % 4 === 3) await page.evaluate("machine.freeze().then(() => machine.resume()).then(() => 0)");
		else {
			await page.evaluate("machine.compact().then(() => 0)");
			assert.equal(await page.evaluate("machine.report.how"), "resumed");
		}
		assert.equal(await run("grep -h BAD /run/s/cow /run/s/aged 2>/dev/null; cat /run/s/cow.err /run/s/age.err"), "");
		const n = Number(await run("grep -c ok /run/s/cow"));
		console.log(`round ${i}: ${n} fork rounds, ${(await run("cat /run/s/count")).trim()} files, swap ${(await run("free -m | awk '/Swap/ {print $3}'")).trim()} MiB, ${JSON.stringify(await page.evaluate("machine.lastCompaction && Math.round(machine.lastCompaction.ms)"))} ms`);
		assert.ok(n >= last);
		last = n;
	}
	await run("touch /run/s/stop; for i in $(seq 100); do grep -q end /run/s/cow && grep -q end /run/s/aged && break; sleep 0.1; done");
	assert.match(await run("cat /run/s/cow"), /end\n$/);
	assert.match(await run("cat /run/s/aged"), /^end\n$/);
	assert.ok(last > 2, "the fork test made progress");
	if (ballast) {
		assert.match(want, new RegExp(` ${ballast * 1048576}\n$`));
		console.log(`swap before the last check: ${(await run("free -m | awk '/Swap/ {print $3}'")).trim()} MiB`);
		assert.equal(await run("cksum </run/b/f"), want, "the ballast");
	}
	assert.equal(await run("dmesg | grep -i -e 'oom' -e '\\<BUG\\>' -e 'corrupt' -e 'bad page'"), "");
	console.log(`PASS ${rounds} rounds ${query}`);
} catch (e) {
	console.log(e);
	console.log(String(await page.evaluate("JSON.stringify(events).slice(-1500)").catch(String)));
	process.exitCode = 1;
} finally {
	await b.close();
	await s.close();
	rmSync(`${WORK}/stress`, { recursive: true, force: true });
}
