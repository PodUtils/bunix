// SPDX-License-Identifier: 0BSD
// A saved kernel keeps its mount while the browser withholds access.

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { page, runCases } from "./storage-run.ts";
import { drop } from "./user-dir.ts";

await runCases({
	async "folder-revisit"(c) {
		const supported = c.s.main.abilities.includes("close-errors");
		writeFileSync(join(c.pc, "proof"), "PC original", "utf8");
		await drop(c.b, c.t.p, c.pc);
		await page(c.t, "bunix.storage.addFolder(dropped, false)");
		assert.equal(await c.t.must("cat /home/user/PC/Work/proof"), "PC original");
		const boot = await c.t.must("cat /proc/sys/kernel/random/boot_id");
		await page(c.t, "bunix.session.sleep()");
		await c.again(`(() => {
			const proto = FileSystemHandle.prototype, query = proto.queryPermission;
			proto.queryPermission = function(options) {
				return this.kind === "directory" && this.name === "Work"
					? Promise.resolve("prompt") : query.call(this, options);
			};
			window.restoreFolderPermission = () => { proto.queryPermission = query; };
		})()`);
		assert.equal((await c.t.report()).how, "resumed");
		assert.equal(await c.t.must("cat /proc/sys/kernel/random/boot_id"), boot);
		const attempt = await c.t.sh("printf changed > /home/user/PC/Work/proof", "user");
		assert.notEqual(attempt.exitCode, 0);
		assert.equal(readFileSync(join(c.pc, "proof"), "utf8"), "PC original");

		await page(c.t, "bunix.storageUi.folders()");
		assert.equal(await page(c.t, 'document.querySelector("#fo-list li")?.dataset.state'), "off");
		assert.equal(await page(c.t, '!document.getElementById("fo-allow").hidden'), supported);
		if (supported) {
			await page(c.t, "restoreFolderPermission()");
			await c.t.p.click("#fo-allow");
			await c.t.p.waitForFunction('document.querySelector("#fo-list li")?.dataset.state === "on"');
			assert.equal(await c.t.must("cat /home/user/PC/Work/proof"), "PC original");
		}
		c.say(`Same boot after restore. Folder disconnected. Connect available: ${supported}.`);
	},
});
