// SPDX-License-Identifier: 0BSD
// One TCP connection stays open over several compactions, with data in both
// directions, and no line is lost or repeated.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import type { Machine } from "../src/machine.ts";
import { SavePlan, type Facts } from "../src/plan.ts";
import { Browser, type Page, WORK } from "./browser.ts";
import { slowStream } from "./review/slow-stream.ts";
import { serve } from "./serve.ts";

function guestCommand(page: Page, command: string) {
	return page.evaluate((cmd) => {
		const { machine } = window as unknown as { machine: Machine };
		return machine.exec(cmd);
	}, command);
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
rmSync(`${WORK}/net`, { recursive: true, force: true });
const s = await serve(0, { "/": process.env.OUT!, "/img/": process.env.IMG! });
const b = await Browser.launch("net");
try {
	const page = b.ctx.pages()[0]!;
	await page.goto(`http://127.0.0.1:${s.port}/index.html?mem=256&net=fake-net-worker.js`);
	await page.waitForFunction("window.failed || (window.machine && window.machine.state === 'running')", null, { timeout: 60_000 });
	await page.evaluate("machine.ready");
	const run = (command: string) => guestCommand(page, command);
	for (let i = 0; i < 40 && !(await run("ip -4 addr show eth0 2>/dev/null || cat /proc/net/fib_trie")).stdout.includes("10.0.2.15"); i++) await sleep(250);
	// A frame can arrive after the page decides to park and before the worker stops the link.
	const frames = await page.evaluate<number, void>("machine.refresh().then(s => s.frames)");
	assert.equal((await run("bash -c 'echo test >/dev/udp/10.9.9.9/9'")).exitCode, 0);
	await sleep(250);
	assert.ok(await page.evaluate<number, void>("machine.refresh().then(s => s.frames)") > frames);
	const late = await page.evaluate(`machine.park({ noJobs: true, idleFrames: ${frames} }).then(() => "parked", e => e.code + "/" + e.detail)`);
	console.log("Park with an old frame count", late);
	assert.equal(late, "save-cancelled/network");
	assert.equal(await page.evaluate("machine.state"), "running");
	await run(`cat >/run/n.sh <<'E'
echo $$ >/run/pid
exec 3<>/dev/tcp/10.9.9.9/77 || exit 1
(i=0; while [ $i -lt 100000 ]; do i=$((i+1)); echo 1 >&3; echo $i >/run/sent; sleep 0.05; done) &
while read -r l <&3; do echo "$l"; done >/run/got
echo closed >>/run/got
E
setsid bash /run/n.sh </dev/null >/dev/null 2>/run/err &`);
	await sleep(1500);
	// Use the same facts and operations as the page uses for a scheduled keep.
	const plan = new SavePlan();
	let step;
	for (let i = 0; i < 30; i++) {
		const stats = await page.evaluate<Facts["stats"], void>("machine.refresh()");
		step = plan.next({ now: Date.now(), hiddenSince: 0, typedAt: 0, stats });
		if (step) break;
		await sleep(250);
	}
	assert.equal(step, "keep");
	const bytes = await page.evaluate<number, void>("machine.freeze().then(async r => { await machine.resume(); return r.bytes; })");
	assert.ok(bytes > 0);
	plan.wrote(bytes);

	await page.waitForFunction("/[$#] $/.test(window.text.replace(/\\x1b[^a-zA-Z]*[a-zA-Z]|\\x1b\\][^\\x07]*\\x07/g, ''))", null, { timeout: 120_000 });
	// With a frame already waiting, send a key just after the release request.
	await page.evaluate("machine.freeze().then(() => 0)");
	await sleep(100);
	const code = await page.evaluate(`(async () => {
		const post = Worker.prototype.postMessage;
		Worker.prototype.postMessage = function (message, ...rest) {
			post.call(this, message, ...rest);
			if (message.op === "release") machine.write("echo key >> /tmp/release-key\\r");
		};
		try { return await machine.release().then(() => "released", e => e.code); }
		finally { Worker.prototype.postMessage = post; }
	})()`);
	assert.equal(code, "save-cancelled");
	assert.equal(await page.evaluate("machine.state"), "running");
	assert.equal((await run("for i in $(seq 50); do test -f /tmp/release-key && break; sleep 0.1; done; cat /tmp/release-key")).stdout, "key\n");
	const pauses = [];
	for (let i = 0; i < 5; i++) {
		const c = JSON.parse(await page.evaluate("machine.compact().then((c) => JSON.stringify(c))")) as { ms: number; freeze: { tries: number } };
		pauses.push([Math.round(c.ms), c.freeze.tries]);
		await sleep(1000);
	}
	// The group of the script's session: the script itself has the word that a pkill -f looks for.
	const r = await run("kill -STOP -$(cat /run/pid); sleep 0.2; cat /run/err; awk '$1!=1||$2!=NR{print \"bad line \" NR \": \" $0; exit}' /run/got; wc -l </run/got; tail -n1 /run/got; cat /run/sent");
	console.log(r.stdout.trim(), "pauses and tries", JSON.stringify(pauses));
	const [n, last, sent] = r.stdout.trim().split("\n");
	assert.ok(Number(n) > 150, r.stdout);
	assert.match(last!, /^1 \d+ \d+$/);
	const sum = Number(last!.split(" ")[2]);
	assert.ok(Number(sent) - sum >= 0 && Number(sent) - sum < 10, `sent ${sent}, the host has ${sum}`);
	console.log("PASS the connection survived 5 compactions");
	await run("kill -CONT -$(cat /run/pid)");
	const before = Number(sent);
	let count = before;
	for (let i = 0; i < 40 && count <= before; i++) {
		await sleep(50);
		count = Number((await run("cat /run/sent")).stdout);
	}
	assert.ok(count > before, "the sender runs before suspend");
	await page.evaluate("machine.suspend().then(() => 0)");
	assert.equal(await page.evaluate("machine.state"), "suspended");
	const next = await b.ctx.newPage();
	await next.goto(page.url());
	await next.waitForFunction("window.failed || window.machine?.state === 'running'", null, { timeout: 60_000 });
	assert.equal(await next.evaluate("machine.report.how"), "resumed");
	await page.close();
	assert.equal((await guestCommand(next, "cat /tmp/release-key")).stdout, "key\n");
	// A new tab has a new host link. Send a value and wait for its acknowledgement.
	const reply = await guestCommand(next, `timeout 10 bash -c '
		exec 3<>/dev/tcp/10.9.9.9/77 || exit 1
		echo 73 >&3 || exit 1
		while read -r connection line sum <&3; do
			if [ "$sum" = 73 ]; then echo "$sum"; exit 0; fi
		done
		exit 1'`);
	assert.equal(reply.exitCode, 0, reply.stderr);
	assert.equal(reply.stdout, "73\n");
	console.log("PASS the resumed guest exchanged data on its new TCP connection");
	console.log("PASS keep, key during release, and suspend to another tab");
	await slowStream(next, command => guestCommand(next, command));
} catch (e) {
	console.log(e);
	process.exitCode = 1;
} finally {
	await b.close();
	await s.close();
}
