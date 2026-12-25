// SPDX-License-Identifier: 0BSD
// The network of the page: without a relay, with a Wisp server on this
// machine, and with the live relays. The last two need the internet.   node test/net.ts [CASE...]

import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import type { RelayFile } from "../../net/src/tokens.ts";
import { relayFile } from "../relay-file.ts";
import { main } from "./case.ts";
import { PROMPT, sleep, type Tab } from "./site.ts";

let live: RelayFile;
const RELAY = 18_731 + Math.floor(Math.random() * 1000), notice = (t: Tab) => t.p.evaluate("document.getElementById('notice').hidden ? '' : document.getElementById('notice-text').textContent") as Promise<string>;

await main({
	/** What works without a relay, and what the page says about the rest. */
	alone: { async run(x) {
		const t = await x.first();
		await t.waitRunning();
		await t.waitText(PROMPT);
		x.match(await t.p.evaluate("document.getElementById('setup-net').textContent"), /apt, Git and SSH use, need a relay/);
		x.match((await t.report()).bar, /Internet: limited/);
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
		x.match(await notice(t), /tried to connect to [\d.]+ on port 443\. This page has no relay/);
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

	/** A connection that brings data all the time stops no save: the machine sleeps, and it moves to another tab. */
	busy: { async run(x) {
		const at = Object.values(networkInterfaces()).flat().find((a) => a && a.family === "IPv4" && !a.internal)!.address, port = RELAY + 1001;
		const wisp = spawn(process.execPath, [join(import.meta.dirname, "../../net/bench/hosts.ts"), "whole", String(RELAY + 1)], { stdio: ["pipe", "inherit", "inherit"] });
		// 50 packets a second.
		const far = createServer((c) => { c.on("error", () => {}); let n = 0; const i = setInterval(() => c.write(`${++n}\n`), 20); c.on("close", () => clearInterval(i)); });
		far.listen(port, at);
		await once(far, "listening");
		await sleep(1000);
		try {
			const a = await x.first(), lines = async (t: Tab) => (await t.must("cat /run/count")).trim().split("\n").map(Number);
			await a.waitRunning();
			await a.waitText(PROMPT);
			await a.p.click("#s-net");
			await a.p.fill("#relay", `ws://127.0.0.1:${RELAY + 1}/`);
			await a.p.click("#relay-ok");
			await a.must(`systemd-run -q --unit=count bash -c 'exec 5<>/dev/tcp/${at}/${port}; cat <&5 >/run/count'; sleep 2`);
			const n = (await lines(a)).length;
			x.ok(n > 40, `the connection brings data: ${n} lines in 2 s`);
			for (let i = 0; i < 5; i++) {
				await a.p.evaluate("bunix.session.sleep()");
				await sleep(300);
				await a.p.evaluate("bunix.session.wake()");
				await sleep(700);
			}
			const got = await lines(a);
			x.ok(got.every((v, i) => v === i + 1) && got.length > n + 40, `after five sleeps the connection has a gap or stopped: ${n}, then ${got.length} lines`);

			const c = await x.tab();
			await c.waitView("other");
			const t0 = Date.now();
			await c.p.click("#take");
			const s = await c.waitRunning();
			x.eq([s.how, s.why?.code], ["resumed", undefined], "the machine with a busy connection, in the second tab");
			x.note(`it moved in ${Date.now() - t0} ms`);
			await a.waitView("other");
			// The image ends the connections of the page before in the first second, and it can hit a new one too (its next version looks at their age).
			let cut = 0;
			const fresh = () => c.sh(`timeout 20 bash -c 'exec 5<>/dev/tcp/${at}/${port}; head -3 <&5'`).then((r) => r.stdout);
			for (const end = Date.now() + 5000; !/^1\n2\n3/.test(await fresh()); cut++) x.ok(Date.now() < end, "a new connection from the second tab");
			if (cut) x.note(`new connections that ended with the old ones: ${cut}`);
			// The far end went with the first tab. A program hears of it at once, if the image can say it.
			if (await c.p.evaluate("bunix.session.system.agent.abilities?.includes('new-link') ?? false")) {
				const state = async () => (await c.sh("systemctl is-active count")).stdout.trim();
				for (const end = Date.now() + 5000; await state() === "active" && Date.now() < end;) await sleep(200);
				x.ok(await state() !== "active", "the program with the old connection hears of its end");
			} else x.note(`this image cannot end the old connection: ${(await c.sh("systemctl is-active count")).stdout.trim()}`);
		} finally {
			wisp.kill();
			far.close();
		}
	} },

	/** The live relays of PodUtils, with the token file of the site: the internet is on, with no question. */
	live: { options: { first(_req, res, path) {
		const head = { "content-type": "application/json", "cross-origin-resource-policy": "same-origin" };
		if (path === "/config.json") return !!res.writeHead(200, head).end(JSON.stringify({ relayFile: "relay.json" }));
		return path === "/relay.json" && !!res.writeHead(200, head).end(JSON.stringify(live));
	} }, async run(x) {
		live = await relayFile();
		const t = await x.first();
		await t.waitRunning();
		await t.waitText(PROMPT);
		x.eq(await t.p.evaluate("document.getElementById('setup-net').textContent"), "", "nothing to say about the internet");
		x.match((await t.report()).bar, /Internet: on/);
		const time = async (what: string, script: string, re: RegExp, user = "user") => {
			const t0 = Date.now(), out = await t.must(script, user, 300_000);
			x.match(out, re, `${what}: ${out}`);
			x.note(`${what}: ${((Date.now() - t0) / 1000).toFixed(1)} s`);
		};
		await t.must("for i in $(seq 100); do getent ahostsv4 example.com >/dev/null && break; sleep 0.1; done");
		await time("one HTTPS page", "curl -sS https://example.com/", /Example Domain/);
		await time("apt-get update and install git", "sudo apt-get -q update >/dev/null && sudo DEBIAN_FRONTEND=noninteractive apt-get -y -q install git >/dev/null 2>&1; git --version", /git version/);
		await time("git clone over HTTPS", "cd ~ && git clone -q --depth 1 https://github.com/octocat/Hello-World.git && ls Hello-World", /README/);
		await time("20 HTTPS connections, 6 at a time", "seq 20 | xargs -P 6 -I{} curl -sS -o /dev/null -w '%{http_code}\n' https://www.debian.org/?{} | sort | uniq -c", /^\s*20 200$/);
		await time("a 50 MB download with the right size", "curl -sS https://speed.cloudflare.com/__down?bytes=50000000 | wc -c", /^50000000$/);
		await time("the greeting of an SSH server", "timeout 20 bash -c 'exec 5<>/dev/tcp/github.com/22; head -n1 <&5'", /^SSH-2.0/);
		const c = await t.sh("curl -sS -m 30 https://example.com:81/");
		x.ok(c.exitCode !== 0, "a closed port is an error");
		await t.p.click("#s-net");
		x.match(await t.p.textContent("#relay-none"), /This site's relays: working/);
	} },

	/** The relay does not answer: the page says it one time, and Linux goes on. */
	dead: { options: { first(_req, res, path) {
		const head = { "content-type": "application/json", "cross-origin-resource-policy": "same-origin" };
		if (path === "/config.json") return !!res.writeHead(200, head).end(JSON.stringify({ relayFile: "relay.json" }));
		return path === "/relay.json" && !!res.writeHead(200, head).end(JSON.stringify({ hosts: ["relay.invalid"], token: "x", expires: Date.now() + 1e7 }));
	} }, async run(x) {
		const t = await x.first();
		await t.waitRunning();
		await t.waitText(PROMPT);
		await t.type("echo typed");
		x.ok((await t.sh("curl -sS -m 40 https://example.com/")).exitCode !== 0, "no connection");
		await sleep(1200);
		x.match(await notice(t), /The relay isn't responding/);
		x.match((await t.report()).bar, /relay isn't responding/);
		x.match(await t.must("curl -sS http://pypi.org/simple/six/ | head -c 2000"), /Links for six/, "the other way still works");
	} },
});
