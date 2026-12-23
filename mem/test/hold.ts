// SPDX-License-Identifier: 0BSD
// A machine that stands still for minutes: no watchdog of its services sees
// that, no service starts again, and its clocks are right after it.
//
//	IMAGE=(name of the image in $IMG) node test/hold.ts [seconds]
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { Browser, WORK } from "./browser.ts";
import { serve } from "./serve.ts";

const seconds = Number(process.argv[2] ?? 610), sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const s = await serve(0, { "/": process.env.OUT!, "/img/": process.env.IMG! }), profile = `hold-${process.pid}`, b = await Browser.launch(profile), page = b.ctx.pages()[0]!;
const exec = (c: string) => page.evaluate((c) => (window as never as { machine: { exec(s: string): Promise<{ stdout: string }> } }).machine.exec(c).then((r) => r.stdout.trim()), c);
/** The services that systemd watches, each with its process. A new process is a new start. */
const SERVICES = "systemctl show -p Id,MainPID,NRestarts,WatchdogUSec $(systemctl list-units --type=service --state=running --no-legend --plain | awk '{print $1}') | paste -sd' ' | sed 's/  /\\n/g'";
try {
	await page.goto(`http://127.0.0.1:${s.port}/index.html?mem=384&zram=1&net=fake-net-worker.js&image=img/${process.env.IMAGE ?? "web-arm64.erofs"}`);
	await page.waitForFunction("window.failed || (window.machine && window.machine.state === 'running')", null, { timeout: 60_000 });
	await exec("for i in $(seq 60); do case $(systemctl is-system-running) in running|degraded) break;; esac; sleep 1; done");
	await sleep(5000);
	const was = await exec(SERVICES), up = Number(await exec("cut -d' ' -f1 /proc/uptime")), faults = await exec("systemctl --failed --no-legend --plain | wc -l");
	assert.match(was, /WatchdogUSec=3min/, "a service with a watchdog");
	for (let i = 0; ; i++) {
		if (await page.evaluate("machine.park({ noJobs: true }).then(() => true, () => false)")) break;
		assert.ok(i < 20, "it does not stand still");
		await sleep(500);
	}
	await sleep(seconds * 1000);
	assert.equal(await page.evaluate("machine.state"), "parked");
	const [up2, wall] = (await exec("cut -d' ' -f1 /proc/uptime; sleep 1; date +%s.%N")).split("\n").map(Number) as [number, number];
	// Longer than half of a watchdog, so that each service has answered again.
	await sleep(100_000);
	console.log(`after ${seconds} s: uptime moved ${(up2 - up).toFixed(1)} s, the wall clock is ${(wall - Date.now() / 1000 + 100).toFixed(1)} s off`);
	assert.equal(await exec(SERVICES), was, "each service is the same process");
	assert.equal(await exec("systemctl --failed --no-legend --plain | wc -l"), faults);
	assert.equal(await exec("journalctl -b --no-pager | grep -i -e 'watchdog timeout' -e 'rcu.*stall' -e 'blocked for more than' | head"), "");
	assert.ok(up2 - up < 30 && Math.abs(wall - Date.now() / 1000 + 100) < 3);
	console.log("PASS long stop");
} catch (e) {
	console.log(e);
	process.exitCode = 1;
} finally {
	await b.close();
	await s.close();
	rmSync(`${WORK}/${profile}`, { recursive: true, force: true });
}
