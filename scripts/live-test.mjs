#!/usr/bin/env node
// SPDX-License-Identifier: 0BSD
// What a new user does, on a site that is up: start Linux, write a file, use
// the network, sleep, wake, close the browser, come back, find the file.
//
//   node scripts/live-test.mjs URL [chrome|msedge|/path/to/browser]...
//
// It needs playwright-core. Exit codes: 0 all passed, 1 not, 64 usage.
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { firstMachine, until } from "./site-user.mjs";

const [url, ...browsers] = process.argv.slice(2);
if (!url) {
	console.error("usage: live-test.mjs URL [chrome|msedge|PATH]...");
	process.exit(64);
}
const { chromium } = createRequire(join(process.cwd(), "x.js"))("playwright-core");
const RUNS = "document.body.dataset.view === 'problem' || (document.body.dataset.view === 'machine' && bunix.session?.state === 'running')";
let bad = 0;

async function visit(browser, profile, name, run) {
	const ctx = await chromium.launchPersistentContext(profile, { headless: true, viewport: { width: 1000, height: 700 }, ...(/[\\/]/.test(browser) ? { executablePath: browser } : { channel: browser }) });
	const t0 = performance.now(), say = (ok, text) => { console.log(`${ok ? "yes" : "NO "} ${browser} ${ctx.browser()?.version() ?? ""}, ${name}: ${text}`); if (!ok) bad++; };
	const p = ctx.pages()[0] ?? await ctx.newPage(), log = [];
	p.on("console", (m) => log.push(m.text()));
	try {
		await p.goto(url);
		await until(p, `['front', 'setup', 'problem', 'machine'].includes(document.body.dataset.view) && crossOriginIsolated`, 60_000);
		if (["front", "setup"].includes(await p.evaluate("document.body.dataset.view"))) await firstMachine(p);
		await until(p, RUNS, 300_000);
		if (await p.evaluate("document.body.dataset.view") === "problem") throw new Error(`the page shows a problem: ${await p.textContent("#problem")}`);
		const { how, why } = await p.evaluate("({ how: bunix.session.how, why: bunix.session.why })");
		// Only the first visit may start Linux: later it goes on from its saved memory.
		say(name === "first visit" || how !== "booted", `${how}${how === "booted" ? ` (${why?.code}: ${why?.detail || "no detail"})` : ""}, ${((performance.now() - t0) / 1000).toFixed(1)} s from the address to the machine`);
		const sh = (script) => p.evaluate(async (s) => { const m = bunix.session.machine; await m.ready; return m.exec({ file: "/bin/bash", args: ["-c", s], user: "root", timeout: 300_000 }); }, script);
		await run({ p, say, sh, async must(script, want) {
			const r = await sh(script), got = r.stdout.trim();
			say(r.exitCode === 0 && (want instanceof RegExp ? want.test(got) : got === want), `${script}: ${got.slice(0, 200)}${r.exitCode ? ` (exit ${r.exitCode}) ${r.stderr.slice(0, 200)}` : ""}`);
		} });
	} catch (e) {
		say(false, `${e.message}\n${log.slice(-10).join("\n")}`);
	} finally {
		await ctx.close();
	}
}

for (const b of browsers.length ? browsers : ["chrome"]) {
	const profile = mkdtempSync(join(tmpdir(), "live-test-"));
	await visit(b, profile, "first visit", async ({ p, say, must }) => {
		await must("systemctl is-system-running --wait", "running");
		await must("echo kept-$((6*7)) >/home/user/live && sync && cat /home/user/live", "kept-42");
		// The network comes up a moment after the prompt.
		await must("t=$(date +%s); until getent hosts example.com >/dev/null; do [ $(($(date +%s) - t)) -lt 30 ] || exit 1; sleep 0.5; done; echo names", "names");
		await must("exec 3<>/dev/tcp/example.com/80; printf 'GET / HTTP/1.0\\r\\nHost: example.com\\r\\n\\r\\n' >&3; head -n 1 <&3 | tr -d '\\r'", /^HTTP\/1\.[01] 200/);
		await must("apt-get update -q >/dev/null 2>&1; apt-get install -y -q hello >/dev/null 2>&1; hello -g installed", "installed");
		// As the button of the page does it: the machine alone can stand between the two halves of a save of the page.
		await p.evaluate("bunix.session.sleep()");
		say(await p.evaluate("bunix.session.machine.state") === "suspended", "it sleeps");
		await p.evaluate("bunix.session.wake()");
		await must("cat /home/user/live", "kept-42");
		// The browser ends hard here, and not as a person closes a tab. Linux still writes after the installation, and then its save would be older than its disk.
		await until(p, "bunix.session.machine.state === 'parked'", 90_000);
	});
	await visit(b, profile, "second visit", async ({ must }) => {
		await must("cat /home/user/live", "kept-42");
		await must("systemctl is-system-running --wait", "running");
	});
	rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
}
process.exit(bad ? 1 : 0);
