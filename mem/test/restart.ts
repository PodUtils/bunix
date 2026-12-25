// SPDX-License-Identifier: 0BSD
// Run prepare before a scheduled PC restart. Run measure on the first visit after it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { arch, cpus, totalmem } from "node:os";
import { join } from "node:path";
import { workDir } from "../../app/test/chrome.ts";
import { Chrome, PROMPT, Tab, TestSite } from "../../app/test/site.ts";

function bootTime(): number {
	let ms: number;
	if (process.platform === "win32") {
		const query = "([DateTimeOffset](Get-CimInstance Win32_OperatingSystem).LastBootUpTime).ToUnixTimeMilliseconds()";
		ms = Number(execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", query], { encoding: "utf8" }).trim());
	} else if (process.platform === "linux") {
		const seconds = /^btime (\d+)$/m.exec(readFileSync("/proc/stat", "utf8"))?.[1];
		ms = Number(seconds) * 1000;
	} else throw new Error("The boot time check needs Windows or Linux.");
	assert.ok(Number.isSafeInteger(ms) && ms > 0 && ms <= Date.now(), "invalid OS boot time");
	return ms;
}

const mode = process.argv[2];
if (process.argv.length !== 3 || (mode !== "prepare" && mode !== "measure" && mode !== "control")) {
	throw new Error("use restart.ts prepare, measure or control with the same TEST_WORK");
}
const dir = workDir("restart-trial"), profile = join(dir, "browser"), state = join(dir, "prepared.json");
const boot = bootTime(), site = new TestSite();
let browser: Chrome | undefined;
try {
	if (mode === "prepare") {
		mkdirSync(dir); // A new trial must use an empty profile.
		await site.start();
		browser = await Chrome.launch(profile);
		const tab = await Tab.open(browser, site), marker = randomUUID();
		await tab.make();
		await tab.waitRunning();
		await tab.waitText(PROMPT);
		await tab.type(`BUNIX_RESTART=${marker}; echo prepared`);
		await tab.waitText(/\nprepared\n/);
		await tab.p.evaluate("bunix.session.sleep()");
		await browser.ctx.newPage();
		await tab.p.close();
		await browser.close();
		browser = undefined;
		writeFileSync(state, JSON.stringify({ boot, at: Date.now(), build: site.site.build, port: site.port, marker }), { flag: "wx" });
		console.log("Saved the shell and closed the test browser.");
	} else {
		const saved = JSON.parse(readFileSync(state, "utf8"));
		assert.match(saved.marker, /^[0-9a-f-]{36}$/);
		assert.equal(saved.build, site.site.build, "the site build changed");
		assert.ok(Number.isInteger(saved.port) && saved.port > 0 && saved.port <= 65535);
		if (mode === "control") assert.equal(boot, saved.boot, "a control needs the same OS boot");
		else assert.ok(boot > saved.at && boot > saved.boot, "the OS has not restarted since preparation");

		await site.start(saved.port);
		// Opening the profile spends its first visit, even if the browser fails.
		writeFileSync(join(dir, "attempt"), mode, { flag: "wx" });
		const start = performance.now();
		browser = await Chrome.launch(profile);
		const launchMs = Math.round(performance.now() - start);
		const tab = await Tab.open(browser, site), report = await tab.waitRunning();
		assert.equal(report.how, "resumed", report.why?.code);
		await tab.p.evaluate("bunix.session.machine.write('echo reply-$BUNIX_RESTART\\r')");
		await tab.waitText(new RegExp(`\\nreply-${saved.marker}\\n`));
		const result = await tab.p.evaluate<{ shellAtMs: number }, void>(`(() => {
			const r = bunix.session.machine.report;
			return { shellAtMs: Math.round(performance.now()), browser: navigator.userAgent,
				documentMs: performance.getEntriesByType("navigation")[0].domContentLoadedEventEnd,
				openMs: r.openMs, load: r.load, workerMs: r.ms };
		})()`);
		console.log(JSON.stringify({ mode, build: saved.build, arch: arch(), cpus: cpus().length,
			memoryMiB: Math.round(totalmem() / 1048576), launchMs, ...result }));
		if (mode === "measure") assert.ok(result.shellAtMs < 5000, "the first shell reply took at least five seconds");
	}
} finally {
	try { await browser?.close(); }
	finally { if (site.server) await site.stop(); }
}
