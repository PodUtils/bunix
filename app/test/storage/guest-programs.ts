// SPDX-License-Identifier: 0BSD
// Exercise installed guest programs on a disposable native folder.

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Chrome, profile, PROMPT, Tab, TestSite } from "../site.ts";
import { allow, drop } from "./user-dir.ts";

const site = await new TestSite().start(), root = profile("guest-programs"), drive = join(root, "Work"), profileDir = join(root, "Profile");
let browser: Chrome | undefined;
try {
	mkdirSync(drive, { recursive: true });
	writeFileSync(join(drive, "hello.c"), '#include <stdio.h>\nint main(void) { puts("shared build"); return 0; }\n', "utf8");
	writeFileSync(join(drive, "package.json"), '{"name":"folder-test","version":"1.0.0","private":true,"files":["hello.c"]}\n', "utf8");
	writeFileSync(join(drive, "edit.txt"), "from Windows\n", "utf8");
	allow(profileDir, site.url.replace(/\/$/, ""), [{ path: drive, directory: true }]);
	browser = await Chrome.launch(profileDir);
	const tab = await Tab.open(browser, site);
	await tab.waitView("front");
	await tab.p.click("#start");
	await tab.waitRunning();
	await tab.waitText(PROMPT);
	console.log(`Published kernel capability close-errors: ${site.main.abilities.includes("close-errors")}`);
	await drop(browser, tab.p, drive);
	await tab.p.evaluate("bunix.storage.addFolder(dropped, false)");
	const path = "/home/user/PC/Work";
	assert.equal(await tab.must(`cat ${path}/edit.txt`, "user"), "from Windows");
	const cases = [
		["vim", "vi", `vi -es -u NONE -c 'set backup' -c '%s/from Windows/from Linux/' -c wq edit.txt && grep -qx 'from Linux' edit.txt`],
		["rsync", "rsync", `mkdir -p mirrored && rsync -rt hello.c mirrored/ && cmp hello.c mirrored/hello.c`],
		["git", "git", `git init -q && git add hello.c && git -c user.name=Test -c user.email=test@invalid commit -qm first && git show HEAD:hello.c | cmp - hello.c`],
		["npm", "npm", `npm pack --offline --ignore-scripts --no-audit --silent && tar -xOzf folder-test-1.0.0.tgz package/hello.c | cmp - hello.c`],
		["build", "cc", `cc hello.c -o hello && test "$(./hello)" = 'shared build'`],
	] as const;
	const failed: string[] = [];
	for (const [name, tool, script] of cases) {
		const installed = await tab.sh(`command -v ${tool}`, "user");
		if (installed.exitCode !== 0) {
			failed.push(`${name}: ${tool} is absent from the guest image`);
			continue;
		}
		const start = performance.now(), result = await tab.sh(`cd ${path} && { ${script}; }`, "user", 120_000);
		console.log(`${name}: exit ${result.exitCode}, ${Math.round(performance.now() - start)} ms, ${result.stderr.trim().slice(-300)}`);
		if (result.exitCode !== 0) failed.push(`${name}: ${result.stderr.trim().slice(-200) || `exit ${result.exitCode}`}`);
		else if (name === "vim") assert.equal(readFileSync(join(drive, "edit.txt"), "utf8"), "from Linux\n");
		else if (name === "rsync") assert.deepEqual(readFileSync(join(drive, "mirrored", "hello.c")), readFileSync(join(drive, "hello.c")));
		else if (name === "build") assert.ok(readFileSync(join(drive, "hello")).length > 0);
	}
	assert.deepEqual(failed, []);
} finally {
	await browser?.close();
	await site.stop();
	rmSync(root, { recursive: true, force: true });
}
