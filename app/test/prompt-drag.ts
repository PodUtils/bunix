// SPDX-License-Identifier: 0BSD
// LEVEL=70% node app/test/prompt-drag.ts --late --throttle
import assert from "node:assert/strict";
import { Tab } from "./site.ts";

// Move the window after Linux answers and before the test can sample xterm.
const heights = [510, 470, 420];
const read = Tab.prototype.must;
Tab.prototype.must = async function (command, ...options) {
	const answer = await read.call(this, command, ...options);
	if (command === "stty size </dev/hvc0" && heights.length) {
		const rows = Number(await this.p.evaluate("bunix.screen.size.rows"));
		await this.p.setViewportSize({ width: 790, height: heights.shift()! });
		await this.waitFor(`bunix.screen.size.rows < ${rows}`);
	}
	return answer;
};

process.env.COUNT = "1";
await import("./prompt.ts");
assert.equal(heights.length, 0, "the window moved during three guest reads");
