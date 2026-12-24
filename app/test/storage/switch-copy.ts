// SPDX-License-Identifier: 0BSD
// Keep the current Linux safe when switching to a verified fallback.

import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Chrome, profile, PROMPT, Tab, TestSite } from "../site.ts";
import { allow, drop, launchFolderBrowser } from "./user-dir.ts";

const mode = process.argv[2] ?? "once";
assert.ok(mode === "once" || mode === "always");
const site = await new TestSite().start(), root = profile("switch-copy"), drive = join(root, "Work"), profileDir = join(root, "Profile");
let browser: Chrome | undefined;
try {
	mkdirSync(drive, { recursive: true });
	allow(profileDir, site.url.replace(/\/$/, ""), [{ path: drive, directory: true }]);
	browser = await launchFolderBrowser(profileDir);
	const tab = await Tab.open(browser, site);
	await tab.waitView("front");
	await tab.p.click("#start");
	await tab.waitRunning();
	await tab.waitText(PROMPT);
	const original = await tab.p.evaluate<string, undefined>("bunix.session.record.id");
	await tab.must("printf three > /home/user/proof && sync");
	await drop(browser, tab.p, drive);
	await tab.p.evaluate("bunix.storage.setCopy(dropped)");
	await tab.p.waitForFunction("bunix.storage.choice.copy?.saved > 0", undefined, { timeout: 180_000 });
	await tab.must("printf four > /home/user/proof && sync");
	await tab.p.evaluate("bunix.storage.copyNow()");
	await tab.p.evaluate("bunix.storage.dropCopy()");
	const folder = join(drive, `bunix-${original.slice(0, 8)}`);
	const indexes = readdirSync(folder).filter((n) => /^index-[abc]\.json$/.test(n)).map((n) => {
		const raw = readFileSync(join(folder, n), "utf8");
		return JSON.parse(raw.slice(raw.indexOf("\n") + 1)) as { seq: number; ckpt: { file: string; bytes: number } };
	}).sort((a, b) => b.seq - a.seq);
	assert.equal(indexes.length, 2);
	const { file, bytes } = indexes[0]!.ckpt;
	writeFileSync(join(folder, file), new Uint8Array(bytes));
	await tab.p.evaluate(`(() => {
		const s = bunix.session, sleep = s.sleep.bind(s);
		window.switchAttempts = 0;
		s.sleep = async () => {
			if (++window.switchAttempts === 1 || ${mode === "always"}) {
				throw Object.assign(new Error("something needs the guest"), {code:"save-cancelled", detail:"something needs the guest"});
			}
			return sleep();
		};
		window.showDirectoryPicker = async () => dropped;
	})()`);
	await tab.p.click("#m-more");
	await tab.p.click("[data-do=copy]");
	await tab.p.waitForFunction("document.getElementById('d-copy').open");
	await tab.p.click("#copy-ok");
	if (mode === "once") {
		await tab.p.waitForFunction(`bunix.session?.record.id !== "${original}" && bunix.session?.state === "running"`, undefined, { timeout: 90_000 });
		assert.ok(await tab.p.evaluate<number, undefined>("switchAttempts") >= 2);
		assert.equal(await tab.must("cat /home/user/proof"), "three");
		assert.match(await tab.p.textContent("#notice-text") ?? "", /newest state of this copy was not complete/);
	} else {
		await tab.p.waitForFunction('window.switchAttempts > 0 && /it stays open|newest state of this copy was not complete/.test(document.getElementById("notice-text").textContent)', undefined, { timeout: 45_000 });
		const attempts = await tab.p.evaluate<number, undefined>("switchAttempts");
		const message = await tab.p.textContent("#notice-text") ?? "";
		assert.equal(await tab.p.evaluate("bunix.session.record.id"), original);
		assert.equal(await tab.must("cat /home/user/proof"), "four");
		const restored = await tab.p.evaluate<string, string>(async (id) => {
			const app = (globalThis as unknown as { bunix: { machines: { list(): Promise<{ id: string; state: string }[]> } } }).bunix;
			return (await app.machines.list()).find((r) => r.id !== id && r.state === "ready")?.id ?? "";
		}, original);
		assert.match(restored, /^[0-9a-f]{32}$/);
		const second = new Tab(await browser.ctx.newPage(), site);
		await second.p.goto(`${site.url}?m=${restored}`);
		await second.waitRunning();
		assert.equal(await second.must("cat /home/user/proof"), "three");
		assert.equal(await tab.must("cat /home/user/proof"), "four");
		console.log(`Original reads four. Restored copy reads three. Sleep attempts: ${attempts}. Notice: ${message}`);
		assert.equal(attempts, 3);
		assert.match(message, /it stays open/);
	}
	console.log(`Cancellation ${mode}: the active guest and the verified fallback had the expected contents.`);
} finally {
	await browser?.close();
	await site.stop();
	rmSync(root, { recursive: true, force: true });
}
