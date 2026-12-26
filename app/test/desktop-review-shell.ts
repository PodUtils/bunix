// SPDX-License-Identifier: 0BSD
// Install a shell in the disposable guest before X starts.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Tab } from "./site.ts";

export async function installReviewShell(t: Tab): Promise<void> {
	const file = process.env.NOTE_SHELL;
	if (!file) return;
	const bytes = readFileSync(file);
	const want = createHash("sha256").update(bytes).digest("hex");
	const target = "/usr/bin/web-desktop-shell.review";
	await t.must(`test -x /usr/bin/web-desktop-shell && : > ${target}`);
	for (let i = 0; i < bytes.length; i += 8192) {
		const data = bytes.subarray(i, i + 8192).toString("base64");
		await t.must(`echo '${data}' | base64 -d >> ${target}`);
	}
	const sum = await t.must(`sha256sum ${target}`);
	if (sum.split(/\s/)[0] !== want) throw new Error("the guest shell differs from its source file");
	await t.must(`chmod 755 ${target} && mv -f ${target} /usr/bin/web-desktop-shell`);
	console.log(`Guest shell SHA-256 ${want}`);
}
