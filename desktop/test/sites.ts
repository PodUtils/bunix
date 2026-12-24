// SPDX-License-Identifier: 0BSD
// Site isolation of Firefox: four web sites in four tabs, the first one with
// two frames of other sites. Each site must have a process of its own, but
// not in a machine with less than 1 GB for Linux, whose page must know that.
// And what the isolation costs in memory and in instructions of the guest.
//
//   node desktop/test/sites.ts [on|off|small]...      (default: on small)
//
//   on     1.5 GB, as the product
//   off    1.5 GB without isolation, to compare
//   small  768 MB, as the product
//
// Environment: see desk.ts. IMAGE has the features desktop and firefox; FILES
// can have the files of both. The sites are in the guest: no internet. SHOT: a
// directory for pictures. MEM: another size for on and off.

import assert from "node:assert/strict";
import { Desk } from "./desk.ts";
import { shares } from "./profile.ts";

const SCRIPT = "/usr/lib/podos/web-desktop", NAMES = ["one", "two", "three", "four", "five", "six"], PORT = 8000;
const url = (n: string, page = "index.html") => `http://${n}.test:${PORT}/${page}`;
const s1 = (ms: number) => Math.round(ms / 100) / 10;

async function round(mode: string): Promise<void> {
	const small = mode === "small";
	const d = new Desk({ name: `sites-${mode}`, memMiB: small ? 768 : Number(process.env.MEM ?? 1536), query: `profile${process.env.QUERY ? `&${process.env.QUERY}` : ""}`, size: { width: 1366, height: 650 } });
	const now = () => d.eval<number>("performance.now()"), profile = () => d.eval<never>("lab.machine.ask(\"profile\")");
	const names = async () => (await d.sh("ps axo comm= | sort | uniq -c")).split("\n").map((l) => l.trim());
	const count = async (name: string) => Number(new RegExp(`^(\\d+) ${name}`, "m").exec((await names()).join("\n"))?.[1] ?? 0);
	try {
		await d.start();
		await d.boot();
		await d.sh("systemctl is-system-running --wait");
		await d.overlay();
		await d.sh(`mkdir -p /srv/www && cd /srv/www && echo '127.0.0.1 ${NAMES.map((n) => `${n}.test`).join(" ")}' >>/etc/hosts
{ echo '<!doctype html><meta charset=utf-8><title>A site</title><script>document.title = "Site " + location.hostname</script>'; for i in $(seq 200); do echo "<p>Line $i of a page with some text to lay out."; done; } >index.html
echo '<!doctype html><title>Frames</title><iframe src=${url("five")}></iframe><iframe src=${url("six")}></iframe>' >frames.html
systemd-run --quiet --unit=www --working-directory=/srv/www python3 -m http.server ${PORT}`);
		assert.match(await d.sh(`${SCRIPT} start; echo rc=$?`), /rc=0/);
		await d.until("the agent", () => d.eval("lab.view.agent.up"));
		// The settings of the page read this word.
		assert.equal(await d.eval("lab.view.agent.can.has('small')"), small, "the page knows about the small profile");
		if (mode === "off") await d.sh("XDG_RUNTIME_DIR=/run/user/1000 systemctl --user set-environment MOZ_FORCE_DISABLE_FISSION=1", "user");
		await d.eval("lab.calm(1000, 0.3)");
		const used = await d.guestUsed(), before = await profile(), t = await now();
		await d.sh(`${SCRIPT} run -- firefox-esr ${url("one", "frames.html")} ${["two", "three", "four"].map((n) => url(n)).join(" ")}`);
		await d.until("all pages", async () => (await d.sh("journalctl -u www --no-pager -o cat | grep -c 'GET /index.html.* 200'")).trim() === "5", 300_000, 500);
		await d.eval("lab.calm(3000, 0.35, 180000)");
		const processes = (await names()).filter((l) => /Web Co|WebExt|RDD|Utility|Socket|Privileged|firefox/.test(l));
		const s = await shares(await profile(), before, "/nonexistent", 1), isolated = await count("Isolated Web Co");
		console.log(JSON.stringify({ mode, memMiB: d.o.memMiB, seconds: s1(await now() - t - 3000), minsns: s.minsns, guestMiB: Math.round(await d.guestUsed() - used), swapMiB: Number(await d.sh("awk '/SwapTotal/{t=$2}/SwapFree/{f=$2}END{print int((t-f)/1024)}' /proc/meminfo")), processes }));
		if (process.env.SHOT) await d.shot(`${process.env.SHOT}/sites-${mode}.png`);
		if (mode === "on") assert.equal(isolated, 6, `a process for each of the 6 sites: ${processes.join(", ")}`);
		else assert.equal(isolated, 0, processes.join(", "));
		console.log(`ok   ${mode}`);
	} catch (e) {
		console.log(`FAIL ${mode}: ${(e as Error).message}`);
		console.log(await names().catch(String));
		process.exitCode = 1;
	}
	await d.close();
}

for (const m of process.argv.length > 2 ? process.argv.slice(2) : ["on", "small"]) await round(m);
