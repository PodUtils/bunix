// SPDX-License-Identifier: 0BSD
// Open a saved guest checkpoint with a read-only folder handle in Chromium.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Chrome, profile, Tab, TestSite } from "./site.ts";
import { checkpoint } from "./storage/checkpoint.ts";
import { allow, drop } from "./storage/user-dir.ts";

async function contents(dir: string): Promise<string[]> {
	const out: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) out.push(...(await contents(path)).map(s => entry.name + "/" + s));
		else {
			const hash = createHash("sha256");
			for await (const bytes of createReadStream(path)) hash.update(bytes);
			out.push(entry.name + " " + hash.digest("hex"));
		}
	}
	return out.sort();
}

async function pictures(browser: Chrome, tab: Tab): Promise<void> {
	const dir = process.env.PICTURES;
	if (!dir) return;
	mkdirSync(dir, { recursive: true });
	const cdp = await browser.ctx.newCDPSession(tab.p);
	for (const [screen, width, height] of [["laptop", 1366, 768], ["phone", 390, 844]] as const) {
		await tab.p.setViewportSize({ width, height });
		for (const theme of ["light", "dark"]) {
			await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
			await tab.p.evaluate("(document.getElementById('open-folder') ?? document.querySelector('[data-do=open]')).scrollIntoView({block:'center'})");
			await tab.p.screenshot({ path: join(dir, `folder-${screen}-${theme}.png`) });
		}
	}
	await tab.p.setViewportSize({ width: 1000, height: 700 });
}

const site = await new TestSite().start(), root = profile("folder-copy"), drive = join(root, "Drive"), user = join(root, "profile");
let browser: Chrome | undefined;
try {
	mkdirSync(drive, { recursive: true });
	allow(user, site.url.slice(0, -1), [{ path: drive, directory: true, write: false }]);
	browser = await Chrome.launch(user);
	const tab = await Tab.open(browser, site, "delete window.showDirectoryPicker; delete window.showSaveFilePicker;");
	await tab.waitView("setup");
	await tab.p.evaluate("void bunix.first()");
	await tab.waitRunning();
	const original = await tab.p.evaluate("bunix.record.id") as string;
	await tab.must("printf checkpoint >/home/user/folder-proof && sync");
	await tab.p.click("#m-more");
	assert.equal(await tab.p.evaluate("!!document.getElementById('open-folder')"), false);
	await tab.p.evaluate("document.getElementById('d-more').close()");
	await tab.p.evaluate("bunix.session.machine.fetchRest()");
	await tab.p.waitForFunction("bunix.session.machine.stats.offline", null, { timeout: 180_000 });
	await tab.p.click("#m-save");
	await tab.p.click("#save-whole");
	const [download] = await Promise.all([tab.p.waitForEvent("download", { timeout: 120_000 }), tab.p.click("#save-ok")]);
	const backup = join(root, "source.bunix");
	await download.saveAs(backup);
	await checkpoint(backup, drive, join(root, "disk"));
	const before = await contents(drive);
	await tab.must("printf original >/home/user/folder-proof && sync");
	await drop(browser, tab.p, drive);
	await tab.p.evaluate("window.showDirectoryPicker = async opts => { if (opts.mode !== 'read') throw Error('write access requested'); return dropped; }");
	await tab.p.click("#m-more");
	await pictures(browser, tab);
	assert.equal(await tab.p.evaluate("document.getElementById('open-folder')?.textContent"), "Open a copy in a folder", "folder action in More");
	await tab.p.click("#open-folder");
	await tab.p.waitForFunction("document.getElementById('d-ask').open");
	await tab.p.click("#d-ask button[value=close]");
	assert.equal(await tab.p.evaluate("bunix.machines.list().then(x => x.length)"), 1);
	const checkpointDir = join(drive, readdirSync(drive)[0]!);
	const image = join(checkpointDir, readdirSync(checkpointDir).find(n => n.endsWith(".erofs"))!);
	const confirm = async () => {
		await tab.p.click("#m-more");
		await tab.p.click("#open-folder");
		await tab.p.click("#ask-yes");
	};
	renameSync(image, image + ".away");
	try {
		await confirm();
		await tab.p.waitForFunction("document.getElementById('notice-text').textContent.includes('required layer is missing')", null, { timeout: 60_000 });
		assert.equal(await tab.p.evaluate("bunix.machines.list().then(x => x.length)"), 1);
		assert.equal(await tab.must("cat /home/user/folder-proof"), "original");
	} finally {
		renameSync(image + ".away", image);
	}
	await confirm();
	await tab.p.waitForFunction(`bunix.record?.id && bunix.record.id !== ${JSON.stringify(original)}`, null, { timeout: 120_000 });
	await tab.waitRunning();
	assert.equal(await tab.must("cat /home/user/folder-proof"), "checkpoint");
	assert.equal(await tab.p.evaluate("bunix.record.parent.machine"), original);
	await tab.must("printf copy >/home/user/folder-proof && sync");
	await tab.p.evaluate("bunix.session.sleep()");
	await tab.p.goto(site.url + "?m=" + original);
	await tab.waitRunning();
	assert.equal(await tab.must("cat /home/user/folder-proof"), "original");
	assert.deepEqual(await contents(drive), before);
	console.log("PASS folder copy: checkpoint opened, original file and source folder unchanged.");
} catch (e) {
	const page = browser?.ctx.pages()[0];
	if (page) console.error(await page.textContent("#notice-text").catch(String), await new Tab(page, site).report().catch(String));
	throw e;
} finally {
	await browser?.close();
	await site.stop();
	rmSync(root, { recursive: true, force: true });
}
