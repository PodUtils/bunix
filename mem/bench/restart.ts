// SPDX-License-Identifier: 0BSD
// Run prepare and check on the same PC, with a normal restart between them.
// Both commands need the same OUT, TEST_WORK, CHROME and NODE_PATH_DIR.
// The browser opens a separate profile. The test never restarts the PC.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Chrome, workDir } from "../../app/test/chrome.ts";
import { PROMPT, Tab, TestSite } from "../../app/test/site.ts";

interface Prepared {
	version: 1;
	build: string;
	port: number;
	profile: string;
	mark: string;
	hostBoot: string;
}

function hostBoot(): string {
	if (process.platform === "win32") {
		const value = execFileSync("powershell", ["-NoProfile", "-Command",
			"(Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().ToFileTimeUtc()",
		], { encoding: "utf8" }).trim();
		if (/^\d+$/.test(value)) return value;
	} else if (process.platform === "linux") {
		const value = /^btime (\d+)$/m.exec(readFileSync("/proc/stat", "utf8"))?.[1];
		if (value) return value;
	}
	throw new Error("Cannot read the host boot time.");
}

const mode = process.argv[2];
if (!["prepare", "check"].includes(mode ?? "") || process.argv.length !== 3) {
	throw new Error("Use node mem/bench/restart.ts prepare or check.");
}
const dir = workDir("restart"), record = join(dir, "prepared.json");
const boot = hostBoot();

if (mode === "prepare") {
	mkdirSync(dir, { recursive: true });
	if (existsSync(record)) throw new Error("A prepared visit exists. Use check, or set TEST_WORK to a new directory.");
	const site = new TestSite(), profile = mkdtempSync(join(dir, "profile-")), mark = randomUUID().replaceAll("-", "");
	await site.start();
	try {
		const browser = await Chrome.launch(profile);
		try {
			const tab = await Tab.open(browser, site);
			await tab.waitView("setup");
			await tab.p.evaluate("void bunix.first()");
			await tab.waitRunning();
			await tab.waitText(PROMPT);
			await tab.type(`X=${mark}; echo "$X" >restart-check; echo prepared-"$X"`);
			await tab.waitText(new RegExp(`\\nprepared-${mark}\\n`));
			await tab.p.evaluate("bunix.session.sleep()");
			assert.equal(await tab.p.evaluate("bunix.session.state"), "asleep");
			// Leave a blank tab. The next launch must make its first request at the measured navigation.
			await browser.ctx.newPage();
			await tab.p.close();
		} finally { await browser.close(); }
		const state: Prepared = { version: 1, build: site.site.build, port: site.port, profile, mark, hostBoot: boot };
		writeFileSync(record, JSON.stringify(state), { encoding: "utf8", flag: "wx" });
		console.log("Prepared a suspended machine for the first visit after a PC restart.");
	} finally { await site.stop(); }
} else {
	const state = JSON.parse(readFileSync(record, "utf8")) as Prepared;
	assert.equal(state.version, 1);
	if (state.hostBoot === boot) throw new Error("The PC has the same boot time. No restart measurement was taken.");
	assert.match(state.mark, /^[0-9a-f]{32}$/);
	if (existsSync(join(dir, "measured"))) throw new Error("The first visit has already been measured.");
	// The browser starts before the server. Its startup time is outside the result.
	const browser = await Chrome.launch(state.profile);
	try {
		const site = new TestSite();
		assert.equal(site.site.build, state.build, "the prepared site build");
		await site.start(state.port);
		try {
			assert.equal(site.asked.length, 0);
			writeFileSync(join(dir, "measured"), "", { flag: "wx" });
			const start = performance.now();
			const tab = await Tab.open(browser, site);
			const report = await tab.waitRunning();
			assert.equal(report.how, "resumed", report.why?.code);
			await tab.waitText(new RegExp(`\\nprepared-${state.mark}\\n`));
			await tab.type('echo resumed-"$X"');
			await tab.waitText(new RegExp(`\\nresumed-${state.mark}\\n`));
			const ms = Math.round(performance.now() - start);
			assert.equal(await tab.must("cat /home/user/restart-check", "user"), state.mark);
			const browserVersion = await tab.p.evaluate<string, void>("navigator.userAgent.match(/Edg\\/[\\d.]+/)?.[0] ?? navigator.userAgent.match(/Chrome\\/[\\d.]+/)?.[0]");
			console.log(JSON.stringify({ build: state.build, platform: process.platform, browser: browserVersion, how: report.how, shellMs: ms }));
			assert.ok(ms < 5000, `The first shell answer took ${ms} ms after the PC restart.`);
		} finally { await site.stop(); }
	} finally { await browser.close(); }
}
