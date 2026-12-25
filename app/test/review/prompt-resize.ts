// SPDX-License-Identifier: 0BSD
// Run the candidate test while the user changes the window height before a cursor query.
import assert from "node:assert/strict";
import { Tab } from "../site.ts";

const type = Tab.prototype.type;
Tab.prototype.type = async function (line: string) {
	if (line.includes("stty -echo -icanon")) {
		const before = await this.p.evaluate<number, void>("bunix.screen.size.rows");
		await this.p.setViewportSize({ width: 790, height: 420 });
		await this.waitFor(`bunix.screen.size.rows !== ${before}`);
		await this.p.evaluate(`bunix.screen.term.onData(data => {
			if (/^\\x1b\\[\\d+;\\d+R$/.test(data)) globalThis.reviewReply = { data, size: bunix.screen.size };
		});`);
		console.log("Rows before second resize", before);
	}
	await type.call(this, line);
};

const waitText = Tab.prototype.waitText;
Tab.prototype.waitText = async function (pattern: RegExp, timeout?: number) {
	const text = await waitText.call(this, pattern, timeout);
	if (pattern.source.startsWith("^DSR ")) {
		const { size, data } = await this.p.evaluate<{ size: { rows: number; cols: number }; data: string }, void>("reviewReply");
		assert.equal(data, `\x1b[${size.rows};${size.cols}R`);
		console.log("Cursor reply at the live size", JSON.stringify(data));
		console.log("Guest result", text.match(pattern)?.[0]);
	}
	return text;
};

await import("../prompt.ts");
