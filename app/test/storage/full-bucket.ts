// SPDX-License-Identifier: 0BSD
// Exercise guest ENOSPC on a separate, bounded browser storage bucket.

import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { Chrome, profile, PROMPT, Tab, TestSite } from "../site.ts";

const site = await new TestSite().start(), dir = profile("full-bucket");
let browser: Chrome | undefined;
try {
	browser = await Chrome.launch(dir);
	const tab = await Tab.open(browser, site);
	await tab.waitView("front");
	await tab.p.click("#start");
	await tab.waitRunning();
	await tab.waitText(PROMPT);
	const quota = await tab.p.evaluate<number, undefined>(`(async () => {
		const limit = 12 * 1048576, bucket = await navigator.storageBuckets.open("folder-quota-test", { quota: limit });
		const amount = (await bucket.estimate()).quota;
		if (!(amount > 0 && amount <= limit)) throw new Error("No bounded storage bucket: " + amount);
		const small = await (await bucket.getDirectory()).getDirectoryHandle("Small", {create:true});
		await bunix.storage.addFolder(small,false);
		return amount;
	})()`);
	await tab.must("printf good > /home/user/PC/Small/good && test \"$(cat /home/user/PC/Small/good)\" = good", "user");
	const before = await tab.must("head -c 18000000 /dev/urandom > /home/user/source && sync && sha256sum /home/user/source", "user");
	const failed = await tab.sh("mv /home/user/source /home/user/PC/Small/too-big", "user");
	assert.notEqual(failed.exitCode, 0);
	assert.match(failed.stderr, /No space left on device/);
	assert.equal(await tab.must("sha256sum /home/user/source", "user"), before);
	assert.equal(await tab.must("cat /home/user/PC/Small/good", "user"), "good");
	console.log(`Guest mv returned ${failed.exitCode} on a ${quota}-byte bucket. The original source hash and the unrelated file survived.`);
} finally {
	await browser?.close();
	await site.stop();
	rmSync(dir, { recursive: true, force: true });
}
