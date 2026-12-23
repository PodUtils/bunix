// SPDX-License-Identifier: 0BSD
// Kills the renderer or the whole browser at a random moment of a compaction,
// a freeze, a boot or a chunk write, again and again on one profile. After
// each kill:
// * the data disk is exported, its journal is replayed, and e2fsck must find
//   nothing;
// * the machine starts again. A resumed machine must agree with its disk (a
//   counter in RAM and in a file), a booted one must have every line that
//   was reported as synced;
// * files named by their SHA-256 must have that hash, and files of the image
//   must have the known sum.
//   node test/kill.ts <kills> [seed]
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { closeSync, ftruncateSync, openSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { Browser, WORK, type Page } from "./browser.ts";
import { serve } from "./serve.ts";
import { rng } from "./util.ts";

const kills = Number(process.argv[2] ?? 100), seed = Number(process.argv[3] ?? Date.now() % 1e9), r = rng(seed);
const sleep = (ms: number) => new Promise<void>((f) => setTimeout(f, ms));
/** The size of the SDK's template disk. */
const DISK = 4096 * 1048576, EXTENT = 8 * 1048576;
const s = await serve(0, { "/": process.env.OUT!, "/img/": process.env.IMG! });
rmSync(`${WORK}/kill`, { recursive: true, force: true });
console.log(`# seed ${seed}`);

const count: Record<string, number> = {};
const tally = (k: string) => (count[k] = (count[k] ?? 0) + 1);
/** The last number that the guest reported after its fsync. */
let acked = 0;
/** The version of the image's address: another one empties the chunk store. */
let version = 1;

const WRITER = String.raw`mkdir -p /root/f /run/x; cd /root
n=$(tail -n1 log 2>/dev/null); n=\${n:-0}
while :; do
 n=$((n+1)); echo $n | dd of=log oflag=append conv=notrunc,fsync status=none; echo $n >/run/x/ram; echo "ack $n;" >/dev/hvc0
 if [ $((n%4)) = 0 ]; then
  head -c $((n*7919%300000)) /dev/urandom >new; h=$(sha256sum <new); dd if=/dev/null of=new oflag=append conv=notrunc,fsync status=none; mv new f/\${h%% *}
  ls -t f | tail -n +60 | (cd f; xargs -r rm)
 fi
done`.replaceAll("\\$", "$");

const CHECK = String.raw`set -e
w=$(cat /run/x/pid 2>/dev/null || :); if [ -n "$w" ]; then kill -STOP $w; sleep 0.1; fi
cd /root; touch log; echo ram $(cat /run/x/ram 2>/dev/null || echo none) disk $(tail -n1 log)
awk 'NR!=$1{print "gap at " NR; exit 1}' log
sync; echo 3 >/proc/sys/vm/drop_caches
mkdir -p f; cd f; for x in *; do [ -e "$x" ] || continue; h=$(sha256sum <$x); [ "\${h%% *}" = "$x" ] || { echo bad file $x; exit 1; }; done; echo files $(ls | wc -l)
cat /usr/bin/perl /usr/bin/bash /usr/lib/aarch64-linux-gnu/libc.so.6 | cksum
if [ -n "$w" ]; then kill -CONT $w; fi`.replaceAll("\\$", "$");

type Exec = { stdout: string; stderr: string; exitCode: number };
const exec = (p: Page, c: string) => p.evaluate((c) => (window as never as { machine: { exec(s: string): Promise<Exec> } }).machine.exec(c), c);

/** Build the raw disk from the exported files, replay the journal in the copy, and check it. */
async function checkDisk(b: Browser, i: number): Promise<void> {
	const page = await b.ctx.newPage(), img = `${WORK}/kill.img`;
	await page.goto(`http://127.0.0.1:${s.port}/export.html`);
	const fd = openSync(img, "w");
	ftruncateSync(fd, DISK);
	s.onPost = (path, body) => {
		const m = /^\/up\/e(\d+)$/.exec(path);
		if (m) writeSync(fd, body, 0, body.length, Number(m[1]) * EXTENT);
	};
	const n = await page.evaluate("window.exportDisk('bunix-data-v1').catch(() => 0)");
	closeSync(fd);
	await page.close();
	if (!n) return void tally("no disk yet");
	const replay = spawnSync(process.env.E2FSCK ?? "e2fsck", ["-p", "-E", "journal_only", img], { encoding: "utf8" });
	if (replay.status !== 0 && replay.status !== 1) throw new Error(`kill ${i}: journal replay ${replay.status}: ${replay.error ?? replay.stderr}\n${replay.stdout}`);
	const r = spawnSync(process.env.E2FSCK ?? "e2fsck", ["-fn", img], { encoding: "utf8" });
	if (r.status !== 0) {
		execFileSync("cp", ["--sparse=always", img, `${WORK}/kill-bad-${i}.img`]);
		throw new Error(`kill ${i}: e2fsck ${r.status}\n${replay.stdout}${replay.stderr}\n${r.stdout}\n${r.stderr}`);
	}
	tally("file system clean");
}

let sum = "";
let b = await Browser.launch("kill"), page = b.ctx.pages()[0]!;
const t0 = Date.now();
try {
	for (let i = 0; i < kills; i++) {
		if (i) await checkDisk(b, i);
		const chunks = r() < 0.35;
		if (chunks) version++;
		await page.goto(`http://127.0.0.1:${s.port}/index.html?mem=384&disk=2048&${process.env.QUERY ?? ""}&image=img/${process.env.IMAGE ?? "web-arm64.erofs"}%3Fv=${version}`);
		const killAt = async (ms: number, what: string) => {
			await sleep(ms);
			const text = String(await Promise.race([page.evaluate("window.text"), sleep(300)]).catch(() => ""));
			acked = Math.max(acked, ...[...text.matchAll(/ack (\d+);/g)].map((m) => Number(m[1])));
			const state = await Promise.race([page.evaluate("window.machine ? window.machine.state : 'loading'"), sleep(300)]).catch(() => "?");
			const whole = r() < 0.5;
			tally(`${what}, ${whole ? "browser" : "renderer"} killed`);
			tally(`state at the kill: ${state}`);
			b.kill(whole ? "browser" : "renderer");
			if (whole) {
				await b.gone();
				await b.ctx.close().catch(() => {});
				b = await Browser.launch("kill");
				page = b.ctx.pages()[0]!;
			} else {
				await sleep(200);
				page = await b.ctx.newPage();
			}
		};
		if (chunks && r() < 0.6) {
			// In the first boot from a new address: every read writes chunks.
			await killAt(r() * 900, "first boot");
			continue;
		}
		await page.waitForFunction("window.failed || (window.machine && window.machine.state === 'running')", null, { timeout: 60_000, polling: 20 });
		const rep = await page.evaluate("[window.failed, window.machine && window.machine.report]") as [string?, { how: string; why?: { code: string } }?];
		assert.equal(rep[0] ?? undefined, undefined);
		tally(`${rep[1]!.how}${rep[1]!.why ? `: ${rep[1]!.why.code}` : ""}`);
		const c = await exec(page, CHECK);
		assert.equal(c.exitCode, 0, `kill ${i}: ${c.stdout} ${c.stderr}`);
		const [, ram, disk] = /^ram (\S+) disk ?(\d*)/.exec(c.stdout)!, last = Number(disk || 0);
		assert.ok(last >= acked || rep[1]!.how === "resumed", `kill ${i}: line ${acked} was synced, the disk has ${last}`);
		if (rep[1]!.how === "resumed") {
			assert.ok(last >= acked, `kill ${i}: a resume lost synced line ${acked}, the disk has ${last}`);
			assert.ok(Math.abs(Number(ram) - last) <= 1, `kill ${i}: RAM has ${ram}, the disk has ${last}`);
		}
		const files = c.stdout.trim().split("\n").at(-1)!;
		sum ||= files;
		assert.equal(files, sum, `kill ${i}: the image's files changed`);
		if (rep[1]!.how === "booted") await exec(page, `cat >/run/w.sh <<'E'\n${WRITER}\nE\nmkdir -p /run/x; setsid sh /run/w.sh </dev/null >/dev/null 2>&1 & echo $! >/run/x/pid`);
		await sleep(200 + r() * 1500);
		const how = r();
		if (chunks) {
			void page.evaluate("void machine.exec('cat $(find /usr -type f) >/dev/null')").catch(() => {});
			await killAt(r() * 1500, "chunk writes");
		} else if (how < 0.6) {
			void page.evaluate("void machine.compact().catch(() => {})").catch(() => {});
			await killAt(r() * 450, "compaction");
		} else if (how < 0.75) {
			void page.evaluate("void machine.freeze().then(() => machine.resume()).catch(() => {})").catch(() => {});
			await killAt(r() * 400, "freeze and thaw");
		} else {
			await page.evaluate("machine.suspend().then(() => 0)");
			await killAt(0, "suspended");
		}
		if (i % 10 === 9) console.log(`# ${i + 1} kills, ${Math.round((Date.now() - t0) / 1000)} s, line ${acked}`);
	}
	await checkDisk(b, kills);
	console.log(JSON.stringify(count, null, 1));
	console.log(`PASS ${kills} kills, seed ${seed}`);
} catch (e) {
	console.log(JSON.stringify(count, null, 1));
	console.log(e);
	console.log(String(await page.evaluate("JSON.stringify(window.events || []).slice(-2000) + String(window.text).slice(-1500)").catch(String)));
	process.exitCode = 1;
} finally {
	await b.close();
	await s.close();
}
writeFileSync(`${WORK}/kill.json`, JSON.stringify({ seed, count }));
