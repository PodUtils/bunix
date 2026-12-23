// SPDX-License-Identifier: 0BSD
// One TCP connection stays open over several compactions, with data in both
// directions, and no line is lost or repeated.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { Browser, WORK } from "./browser.ts";
import { serve } from "./serve.ts";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
rmSync(`${WORK}/net`, { recursive: true, force: true });
const s = await serve(0, { "/": process.env.OUT!, "/img/": process.env.IMG! });
const b = await Browser.launch("net");
try {
	const page = b.ctx.pages()[0]!;
	await page.goto(`http://127.0.0.1:${s.port}/index.html?mem=256&net=fake-net-worker.js`);
	await page.waitForFunction("window.failed || (window.machine && window.machine.state === 'running')", null, { timeout: 60_000 });
	const run = (c: string) => page.evaluate((c) => (window as never as { machine: { exec(s: string): Promise<{ stdout: string; stderr: string }> } }).machine.exec(c), c);
	for (let i = 0; i < 40 && !(await run("ip -4 addr show eth0 2>/dev/null || cat /proc/net/fib_trie")).stdout.includes("10.0.2.15"); i++) await sleep(250);
	await run(`cat >/run/n.sh <<'E'
echo $$ >/run/pid
exec 3<>/dev/tcp/10.9.9.9/77 || exit 1
(i=0; while [ $i -lt 100000 ]; do i=$((i+1)); echo 1 >&3; echo $i >/run/sent; sleep 0.05; done) &
while read -r l <&3; do echo "$l"; done >/run/got
echo closed >>/run/got
E
setsid bash /run/n.sh </dev/null >/dev/null 2>/run/err &`);
	await sleep(1500);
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
} catch (e) {
	console.log(e);
	process.exitCode = 1;
} finally {
	await b.close();
	await s.close();
}
