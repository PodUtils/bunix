// SPDX-License-Identifier: 0BSD
// A parked machine in a real browser. It stands still, its save stays good
// for its disk, and it goes on by itself for a key, an order of the page and
// a frame from the network. After a kill the next visit goes on from it.
//
//	IMAGE=(name of the image in $IMG) node test/park.ts [visits]
//	HEAD=1: with a window
//	COLD=(a command): run it before each visit, to empty the cache of the
//	system. It gets the directories of the profile and of the browser.
//	ASK_JOBS=1: the image can name the jobs of the user, so the page asks it
//
// The proof that it is the same machine is a random value that only a shell
// variable has: a new shell can read each file, but not this.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import { dirname } from "node:path";
import { Browser, WORK, type Page } from "./browser.ts";
import { serve } from "./serve.ts";

const visits = Number(process.argv[2] ?? 20), sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const s = await serve(0, { "/": process.env.OUT!, "/img/": process.env.IMG! });
const url = (q = "") => `http://127.0.0.1:${s.port}/index.html?mem=384&zram=1&net=fake-net-worker.js&image=img/${process.env.IMAGE ?? "web-arm64.erofs"}${q}`;
const profile = `park-${process.pid}`;
const launch = () => Browser.launch(profile, { headless: !process.env.HEAD });
let b = await launch(), page = b.ctx.pages()[0]!;

interface Stats { saved: boolean; fresh: boolean; jobs: string[] | null; quietSince: number | null; busy: number }
const ev = <T>(code: string) => page.evaluate(code) as Promise<T>;
const state = () => ev<string>("machine.state");
const stats = () => ev<Stats>("machine.refresh()");
const exec = (c: string) => page.evaluate((c) => (window as never as { machine: { exec(s: string): Promise<{ stdout: string }> } }).machine.exec(c).then((r) => r.stdout), c);
const waitFor = (what: string, ms = 60_000) => page.waitForFunction(what, null, { timeout: ms, polling: 5 });
async function open(p: Page, q = ""): Promise<{ how: string; why?: unknown }> {
	page = p;
	await page.goto(url(q));
	await waitFor("window.failed || (window.machine && window.machine.state !== 'off' && window.machine.state !== 'starting')");
	assert.equal(await ev("window.failed"), undefined);
	return ev("machine.report");
}
/** Type a line, and wait until the console has the answer. The result is the time in ms. */
async function typed(line: string, answer: string): Promise<number> {
	return page.evaluate(async ({ line, answer }) => {
		const w = window as never as { machine: { write(s: string): void }; text: string }, from = w.text.length, t0 = performance.now();
		w.machine.write(line);
		while (!w.text.slice(from).includes(answer)) {
			if (performance.now() - t0 > 20_000) throw new Error(`no answer ${answer}: ${w.text.slice(-300)}`);
			await new Promise((r) => setTimeout(r, 2));
		}
		return performance.now() - t0;
	}, { line, answer });
}
/** Park now. A guest that has something to do gets some tries. */
async function park(): Promise<{ parkMs: number; ms: number; bytes: number; pages: number }> {
	for (let i = 0; ; i++) {
		try {
			return JSON.parse(await ev("machine.park({ noJobs: true }).then((r) => JSON.stringify(r))"));
		} catch (e) {
			if (i > 20 || !/save-cancelled|device-busy|task-busy/.test(String(e))) throw e;
			await sleep(250);
		}
	}
}
const median = (n: number[]) => n.sort((x, y) => x - y)[n.length >> 1]!;

try {
	const first = await open(page);
	assert.equal(first.how, "booted");
	await exec("true");
	// A shell on the console that nobody else has.
	await waitFor("/[$#] $/.test(window.text.replace(/\\x1b[^a-zA-Z]*[a-zA-Z]|\\x1b\\][^\\x07]*\\x07/g, ''))", 120_000).catch(() => {});
	const secret = randomBytes(6).toString("hex");
	await typed(`X=${secret}; N=0; echo a$((40+2))b\r`, "a42b");
	await sleep(3000);

	// 1. It stands still, and the save stays good.
	const r = await park();
	console.log("park", JSON.stringify(r));
	assert.equal(await state(), "parked");
	for (let i = 0; i < 8; i++) {
		await sleep(1000);
		const x = await stats();
		assert.deepEqual([await state(), x.saved, x.fresh], ["parked", true, true], "a look at it does not wake it");
	}

	// 2. A key wakes it, and it is the same shell.
	const wakes: number[] = [], parks: number[] = [], bytes: number[] = [];
	for (let i = 0; i < 10; i++) {
		wakes.push(await typed(`echo c$X$((0+${i}))d\r`, `c${secret}${i}d`));
		assert.equal(await state(), "running");
		await sleep(800);
		const p = await park();
		parks.push(p.parkMs + p.ms);
		bytes.push(p.bytes);
	}
	const plain: number[] = [];
	await exec("true");
	for (let i = 0; i < 10; i++) plain.push(await typed(`echo e$((0+${i}))f\r`, `e${i}f`));
	console.log(`key to answer: parked ${median(wakes).toFixed(0)} ms (most ${wakes.at(-1)!.toFixed(0)}), running ${median(plain).toFixed(0)} ms; a park ${median(parks).toFixed(0)} ms, ${(median(bytes) / 1e6).toFixed(1)} MB`);

	// 3. An order of the page wakes it, and a key during the save stops the save.
	await park();
	assert.equal(await exec("echo hello"), "hello\n");
	assert.equal(await state(), "running");
	let stopped = 0;
	for (let i = 0; i < 12; i++) {
		await sleep(500);
		const [how] = await Promise.all([ev<string>("machine.park({ noJobs: true }).then(() => 'parked', (e) => e.message)"), sleep(i * 12).then(() => ev("machine.write('\\r')"))]);
		if (/save-cancelled/.test(how)) stopped++;
		else assert.ok(how === "parked" || /device-busy|task-busy/.test(how), how);
		await typed(`echo g\${X}${i}h\r`, `g${secret}${i}h`);
	}
	assert.ok(stopped > 0, "a key came during a save");
	console.log(`a key during the save: ${stopped} of 12 saves were stopped, and no key was lost`);

	// 4. The network wakes it. A connection that brings something all the time does not let it stand still.
	const reader = (port: number) => exec(`setsid bash -c 'exec 3<>/dev/tcp/10.9.9.9/${port}; while read -r l <&3; do echo "$l"; done >/run/got${port}' </dev/null >/dev/null 2>&1 &`);
	const got = (port: number) => exec(`awk '$2!=NR{print "bad line " NR; exit}' /run/got${port}; wc -l </run/got${port}; pkill -f 1[0].9.9.9/${port}`);
	await reader(77);
	await sleep(1000);
	const busy = await ev<string>("machine.park({ noJobs: true }).then(() => 'parked', (e) => e.message)");
	assert.match(busy, /save-cancelled: network/);
	assert.match(await got(77), /^\d+\n$/);
	await reader(78);
	await sleep(1000);
	await ev("window.woke = 0; machine.addEventListener('wake', (e) => window.woke += e.detail === 'network'); 0");
	for (let i = 0; i < 8; i++) {
		await ev("machine.park({ noJobs: true }).catch(() => 0).then(() => 0)");
		await sleep(700);
	}
	const lines = await got(78);
	assert.match(lines, /^\d+\n$/);
	console.log(`the network woke it ${await ev("woke")} times, ${lines.trim()} lines without a gap`);
	assert.ok(await ev<number>("woke") > 1 && Number(lines) > 2);

	// 5. The clocks after a long stop: the wall clock is right, and the other one did not jump.
	await sleep(1500);
	const up = Number((await exec("cut -d' ' -f1 /proc/uptime")).trim());
	await sleep(500);
	await park();
	await sleep(36_000);
	const [up2, wall] = (await exec("cut -d' ' -f1 /proc/uptime; sleep 0.5; date +%s.%N")).trim().split("\n").map(Number) as [number, number];
	console.log(`after 36 s: uptime moved ${(up2 - up).toFixed(1)} s, the wall clock is ${(wall - Date.now() / 1000).toFixed(2)} s off`);
	assert.ok(up2 - up < 10 && up2 > up && Math.abs(wall - Date.now() / 1000) < 1);

	// 6. Later visits: work, stand still, a kill or a close, and go on from it.
	const times: number[] = [];
	let n = 0;
	for (let i = 0; i < visits; i++) {
		await typed(`N=$((N+1)); echo k$X$N,\r`, `k${secret}${++n},`);
		if (i % 3 === 2) await exec(`echo ${n} >>/root/visits`);
		await ev("window.t0 = performance.now(); 0");
		if (!i || i % 4 === 3) await park();
		else await waitFor("machine.state === 'parked'", 30_000);
		await sleep(i % 2 ? 0 : 3000);
		const how = i % 3 ? "kill" : "close";
		if (how === "kill") b.kill("browser");
		await b.close();
		if (process.env.COLD) {
			const dirs = [`${WORK}/${profile}`, dirname(process.env.CHROME!)], ps = /\.ps1$/.test(process.env.COLD) ? ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"] : null;
			execFileSync(ps ? "powershell" : process.env.COLD, ps ? [...ps, process.env.COLD] : dirs, { stdio: "inherit" });
		}
		const start = performance.now();
		b = await launch();
		// A browser that was killed can bring its old tab back, and that one has the machine then.
		const old = b.ctx.pages().map((p) => p.url());
		if (old.some((u) => u !== "about:blank")) console.log(`tabs that the browser brought back: ${old}`);
		for (const p of b.ctx.pages().slice(1)) await p.close();
		const t0 = performance.now(), rep = await open(b.ctx.pages()[0]!, `&plan=1${process.env.ASK_JOBS ? "" : "&nojobs=1"}`);
		assert.equal(rep.how, "resumed", `visit ${i} after a ${how}: ${JSON.stringify(rep)}`);
		await typed(`echo m$X$N,\r`, `m${secret}${n},`);
		times.push(performance.now() - t0);
		console.log(`visit ${i + 1} after a ${how}: ${times.at(-1)!.toFixed(0)} ms (the browser before that ${(t0 - start).toFixed(0)} ms), ${JSON.stringify(await ev("(({ ms, openMs, load }) => ({ ms: Math.round(ms), openMs: Math.round(openMs), loadMs: Math.round(load.ms) }))(machine.report)"))}`);
	}
	const files = (await exec("tail -n1 /root/visits 2>/dev/null; dmesg | grep -e 'EXT4-fs error' -e 'BUG:' -e '[Cc]orrupt' -e 'did not park'")).trim();
	assert.match(files, /^\d*$/);
	console.log(`${visits} of ${visits} later visits went on with the same shell; from the address to its answer: median ${median(times).toFixed(0)} ms, most ${times.at(-1)!.toFixed(0)} ms`);
	console.log("PASS parked machine");
} catch (e) {
	console.log(e);
	console.log(String(await ev("JSON.stringify(window.events || []).slice(-2500) + String(window.text).slice(-600)").catch(String)));
	process.exitCode = 1;
} finally {
	await b.close();
	await s.close();
	rmSync(`${WORK}/${profile}`, { recursive: true, force: true });
}
