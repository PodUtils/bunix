// SPDX-License-Identifier: 0BSD
// Return twice to a guest whose read-only base is an actual native file.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { allow, drop, launchFolderBrowser } from "../storage/user-dir.ts";
import { profile, PROMPT, Tab, TestSite } from "../site.ts";

const site = await new TestSite().start(), dir = profile("hold-native"), folder = `${dir}-files`, name = "base.bunix";
mkdirSync(folder, { recursive: true });
allow(dir, site.url.replace(/\/$/, ""), [{ path: folder, directory: true }]);
const sum = async () => {
	const hash = createHash("sha256");
	for await (const bytes of createReadStream(join(folder, name))) hash.update(bytes);
	return hash.digest("hex");
};
let browser = await launchFolderBrowser(dir);
let t = await Tab.open(browser, site);
try {
	await t.make();
	await t.waitRunning();
	await t.waitText(PROMPT);
	await t.must("echo base >/home/user/base-marker; sync");
	await drop(browser, t.p, folder);
	const synced = await t.p.evaluate(`(async () => {
		const s = bunix.session, to = await dropped.getFileHandle("${name}", { create: true });
		return s.saveTo({ to, about: bunix.storage.about(s.record, s.release), whole: false });
	})()`);
	assert.equal(synced, true);
	const hash = await sum(), id = await t.p.evaluate("bunix.session.record.id");
	await t.p.evaluate(`bunix.offered.place = true; globalThis.showOpenFilePicker = async () => [await dropped.getFileHandle("${name}")]`);
	await t.p.click("#m-more");
	await t.p.click("[data-do=open]");
	await t.waitFor("document.getElementById('d-open').open");
	await t.p.click("#open-place");
	// The file test owns the new machine. Finish saving the source separately.
	await t.p.evaluate("bunix.session.sleep()");
	await t.p.click("#open-ok");
	await t.waitFor(`bunix.session?.record.id !== ${JSON.stringify(id)} && bunix.session?.state === "running"`, 120000);
	const layered = await t.p.evaluate<string, undefined>("bunix.session.record.id");
	const address = { url: `${site.url}?m=${encodeURIComponent(layered)}` };
	assert.equal(await t.must("cat /home/user/base-marker"), "base");
	await t.must("echo changed >/home/user/layer-marker; sync");
	await t.type("NATIVE=held; echo ready-$((7*7))");
	await t.waitText(/\nready-49\n/);
	await t.p.evaluate("bunix.session.sleep()");
	await t.p.goto(address.url);
	assert.equal((await t.waitRunning()).how, "resumed");
	assert.equal(await t.p.evaluate("bunix.session.machine.saveNow(2000)"), true);
	browser.kill("browser");
	await browser.gone();
	await browser.close();
	browser = await launchFolderBrowser(dir);
	t = await Tab.open(browser, address);
	assert.equal((await t.waitRunning()).how, "resumed");
	await t.type("echo shell-$NATIVE");
	await t.waitText(/\nshell-held\n/);
	assert.equal(await t.must("cat /home/user/base-marker /home/user/layer-marker"), "base\nchanged");
	assert.equal(await sum(), hash);
	console.log("Two native-file returns kept the shell, base and overlay. The base file hash stayed the same.");
} catch (e) {
	console.log(await t.report().catch(String));
	console.log(await t.p.evaluate("document.body.innerText.slice(-1800)").catch(String));
	console.log(browser.console.slice(-12));
	throw e;
} finally {
	await browser.close();
	await site.stop();
	rmSync(dir, { recursive: true, force: true });
	rmSync(folder, { recursive: true, force: true });
}
