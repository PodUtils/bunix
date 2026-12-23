// SPDX-License-Identifier: 0BSD
// The network of the page: without a relay, and with a Wisp server on this
// machine. The relay test needs the Internet.   node test/net.ts [CASE...]

import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { join } from "node:path";
import { main } from "./case.ts";
import { PROMPT, sleep, type Tab } from "./site.ts";

const RELAY = 18_731 + Math.floor(Math.random() * 1000), notice = (t: Tab) => t.p.evaluate("document.getElementById('notice').hidden ? '' : document.getElementById('notice-text').textContent") as Promise<string>;

await main({
	/** What works without a relay, and what the page says about the rest. */
	alone: { async run(x) {
		const t = await x.first();
		await t.waitRunning();
		await t.waitText(PROMPT);
		x.match(await t.p.evaluate("document.getElementById('first-net').textContent"), /apt, git and ssh, do not work until you set a relay/);
		x.match((await t.report()).bar, /Internet: web names only/);
		const n0 = Date.now();
		x.match(await t.must("for i in $(seq 100); do getent ahostsv4 deb.debian.org && break; sleep 0.1; done | head -1"), /^\d+\.\d+\.\d+\.\d+/, "a name");
		x.note(`names work ${Date.now() - n0} ms after the prompt of a new machine`);
		x.ok((await t.sh("getent ahostsv4 no-such-name.invalid")).exitCode !== 0, "a name that does not exist fails");
		x.match(await t.must("curl -sS http://pypi.org/simple/six/ | head -c 2000"), /Links for six/, "plain HTTP to a site that allows it");
		x.ok(!/relay/.test(await notice(t)), "no notice for the services of the system");
		await t.type("echo typed");
		const t0 = Date.now(), c = await t.sh("curl -sS https://example.com/");
		x.eq(c.exitCode, 7, "a raw connection fails");
		x.ok(Date.now() - t0 < 3000, "and it fails at once");
		await sleep(1200);
		x.match(await notice(t), /tried to reach [\d.]+, port 443. This page has no relay/);
		x.note(`curl says: ${c.stderr.trim()}`);
	} },

	/** All programs work with a relay, and it can be set and taken away while Linux runs. */
	relay: { async run(x) {
		const t = await x.first();
		await t.waitRunning();
		await t.waitText(PROMPT);
		x.eq((await t.sh("curl -sS https://example.com/")).exitCode, 7, "no relay yet");
		const wisp = spawn(process.execPath, [join(import.meta.dirname, "../../net/bench/hosts.ts"), "whole", String(RELAY)], { stdio: ["pipe", "inherit", "inherit"] });
		// A far end of the test itself, which counts.
		const far = createServer((c) => { c.on("error", () => {}); let n = 0; const i = setInterval(() => c.write(`${++n}\n`), 200); c.on("close", () => clearInterval(i)); });
		far.listen(RELAY + 1000);
		await once(far, "listening");
		await sleep(1000);
		try {
			await t.p.click("#s-net");
			await t.p.fill("#relay", "http://wrong");
			await t.p.click("#relay-ok");
			x.eq(await t.p.evaluate("document.getElementById('relay-bad').hidden"), false, "a wrong address is refused");
			await t.p.fill("#relay", `ws://127.0.0.1:${RELAY}/`);
			await t.p.click("#relay-ok");
			x.match(await t.must("curl -sSL https://example.com/"), /Example Domain/, "HTTPS through the relay");
			x.match(await t.must("sleep 1; echo") + (await t.report()).bar, /Internet: on/);
			const t0 = Date.now();
			await t.type("sudo apt-get update && sudo apt-get install -y hello && hello");
			await t.waitText(/\nHello, world!\n/, 240_000);
			x.note(`apt-get update and install from the Debian archive: ${((Date.now() - t0) / 1000).toFixed(0)} s`);
			x.match(await t.must("cat $(which hello) | file - ; dpkg -V hello && echo same"), /same/);
			// A connection lives through a compaction and a sleep.
			await t.must(`systemd-run -q --unit=nc sh -c 'exec 5<>/dev/tcp/127.0.0.1/1; exit 1'; systemd-run -q --unit=count bash -c 'exec 5<>/dev/tcp/10.0.2.2/${RELAY + 1000}; cat <&5 >/run/count' || true; sleep 1`);
			const via = await t.sh("cat /run/count | wc -l");
			if (Number(via.stdout) > 0) {
				await t.p.evaluate("bunix.session.machine.compact().then(() => 0)");
				await t.p.evaluate("bunix.session.sleep()");
				await sleep(1500);
				await t.p.evaluate("bunix.session.wake()");
				await sleep(2000);
				const got = (await t.must("cat /run/count")).split("\n").map(Number);
				x.ok(got.every((n, i) => n === i + 1) && got.length > Number(via.stdout) + 5, `the connection has a gap or stopped: ${got.length} lines, before ${via.stdout}`);
				x.note(`one connection over a compaction and a sleep: ${got.length} lines, no gap`);
			} else x.note("the relay does not reach this machine, so the long connection was not tested");
			await t.p.click("#s-net");
			await t.p.fill("#relay", "");
			await t.p.click("#relay-ok");
			x.eq((await t.sh("curl -sS https://example.com/")).exitCode, 7, "the relay is gone");
		} finally {
			wisp.kill();
			far.close();
		}
	} },
});
