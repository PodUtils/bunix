// SPDX-License-Identifier: 0BSD
// Run against a packed Debian site with CHROME, NODE_PATH_DIR, OUT and TEST_WORK.
// The guest runs both OpenSSH SFTP processes so the trial needs no live relay.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { Chrome, profile, Tab, TestSite } from "../../app/test/site.ts";

const site = await new TestSite().start();
const dir = profile("copy-crash"), tmp = "/run/copy-crash", dest = "/home/user/copy-crash.bin";
const seed = randomBytes(32), count = 65537, hash = createHash("sha256");
for (let i = 0; i < count; i++) hash.update(seed);
const expected = hash.digest("hex");
const helper = readFileSync(path.join(import.meta.dirname, "../share/copy.py")).toString("base64");
// Use the checked helper's real publication commands and an OpenSSH SFTP server on its normal pipes.
const adapter = Buffer.from(`#!/bin/sh
if [ "$1" = --sftp ]; then
	exec sftp -q -R 4 -B 32768 -b "$2" -D /usr/lib/openssh/sftp-server
fi
exec sh -c "$1"
`).toString("base64");

let browser: Chrome | undefined;
try {
	browser = await Chrome.launch(dir);
	const tab = await Tab.open(browser, site);
	await tab.waitView("front");
	await tab.p.click("#start");
	await tab.waitRunning();
	await tab.must(`set -e
		umask 077
		mkdir ${tmp}
		test ! -e ${dest}
		cd ${tmp}
		printf %s '${helper}' | base64 -d > copy.py
		printf %s '${adapter}' | base64 -d > ssh.sh
		python3 -c "open('source', 'wb').write(bytes.fromhex('${seed.toString("hex")}') * ${count})"
		echo baseline > /home/user/copy-crash-before
		sync /home/user/copy-crash-before
		sync /home/user`);
	await tab.p.evaluate("bunix.session.keep().then(() => 0)");
	const answer = await tab.sh(`cd ${tmp} && BUNIX_CODE=unused python3 copy.py put source ${dest}`);
	assert.equal(answer.exitCode, 0, answer.stderr);
	assert.ok(answer.stdout.trimEnd().endsWith(`Verified SHA-256 ${expected}`), answer.stdout);
	browser.kill("browser");
	await browser.gone();
	assert.equal(browser.processes().length, 0);
	await browser.close();

	browser = await Chrome.launch(dir);
	const reopened = await Tab.open(browser, site);
	const report = await reopened.waitRunning();
	assert.equal(await reopened.must("cat /home/user/copy-crash-before"), "baseline");
	const actual = await reopened.must(`sha256sum < ${dest}`);
	assert.equal(actual.split(/\s+/)[0], expected, "the acknowledged upload changed across browser death");
	console.log(`${seed.length * count} bytes survived browser death; guest ${report.how}; SHA-256 ${expected}`);
} finally {
	await browser?.close();
	await site.stop();
	rmSync(dir, { recursive: true, force: true });
}
