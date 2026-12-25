// SPDX-License-Identifier: 0BSD
// Check whether the browser protects the destination until close finishes.
// Both versions of the text file belong to this test.

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Chrome, profile, Tab, TestSite } from "../site.ts";
import { allow, drop } from "./user-dir.ts";

const site = await new TestSite().start(), dir = profile("drive-close");
const drive = `${dir}-drive`, path = join(drive, "work.txt"), replacement = join(drive, "edited.txt");
let browser: Chrome | undefined;
try {
	mkdirSync(drive);
	writeFileSync(path, "original", "utf8");
	writeFileSync(replacement, "PC edit", "utf8");
	allow(dir, site.url.replace(/\/$/, ""), [{ path: drive, directory: true }]);
	browser = await Chrome.launch(dir);
	const tab = await Tab.open(browser, site);
	await drop(browser, tab.p, drive);
	const before = await tab.p.evaluate(`(async () => {
		const handle = await dropped.getFileHandle("work.txt");
		globalThis.pendingFile = await handle.createWritable({ mode: "exclusive" });
		await pendingFile.write("Linux edit");
		return (await handle.getFile()).text();
	})()`);
	assert.equal(before, "original");
	try {
		renameSync(replacement, path);
	} catch (e) {
		if (!["EPERM", "EACCES", "EBUSY"].includes((e as NodeJS.ErrnoException).code ?? "")) throw e;
		await tab.p.evaluate("pendingFile.abort()");
		assert.equal(readFileSync(path, "utf8"), "original");
		assert.equal(readFileSync(replacement, "utf8"), "PC edit");
		console.log("The OS refused to replace the open destination.");
	}
	if (readFileSync(path, "utf8") === "PC edit") {
		const result = await tab.p.evaluate(`pendingFile.close().then(() => "closed", e => e.name)`);
		console.log(`External replacement succeeded. Browser close returned ${result}.`);
		assert.equal(readFileSync(path, "utf8"), "PC edit", "save-over must preserve the intervening file");
	}
} finally {
	await browser?.close();
	await site.stop();
	rmSync(drive, { recursive: true, force: true });
	rmSync(dir, { recursive: true, force: true });
}
