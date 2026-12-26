// SPDX-License-Identifier: 0BSD
// LEVEL=70% node app/test/prompt-drag.ts --late --throttle
import assert from "node:assert/strict";
import { Tab } from "./site.ts";

// Move the window after Linux answers and before the test can sample xterm.
const heights = [1000, 700, 360];
const read = Tab.prototype.must;
Tab.prototype.must = async function (command, ...options) {
	const answer = await read.call(this, command, ...options);
	if (command === "stty size </dev/hvc0" && heights.length) {
		const before = Number(await this.p.evaluate("bunix.screen.size.rows"));
		const guestRows = Number(answer.split(" ")[0]);
		const height = heights.shift()!;
		await this.p.setViewportSize({ width: 790, height });
		// A toolbar can also change the terminal by one or two rows.
		await this.waitFor(`innerHeight === ${height} && Math.abs(bunix.screen.size.rows - ${before}) >= 6
			&& Math.abs(bunix.screen.size.rows - ${guestRows}) >= 6`, 8000);
		console.log("Window height", height, "guest rows before resize", guestRows, "screen rows after resize", await this.p.evaluate("bunix.screen.size.rows"));
	}
	return answer;
};

process.env.COUNT = "1";
await import("./prompt.ts");
assert.equal(heights.length, 0, "the window moved during three guest reads");
