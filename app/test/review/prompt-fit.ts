// SPDX-License-Identifier: 0BSD
// Change only the browser viewport. Let the candidate take both measurements.
import assert from "node:assert/strict";
import { Tab } from "../site.ts";

const when = process.argv.includes("--before-stty") ? "stty" : "query";
const readSize = (tab: Tab) => tab.p.evaluate<string, void>("bunix.screen.size.rows + ' ' + bunix.screen.size.cols");

async function resize(tab: Tab): Promise<void> {
	const before = await readSize(tab);
	await tab.p.setViewportSize({ width: 790, height: 420 });
	await tab.waitFor(`bunix.screen.size.rows !== ${Number(before.split(" ")[0])}`);
	console.log("Screen before and after resize", before, await readSize(tab));
}

const must = Tab.prototype.must;
Tab.prototype.must = async function (script, user, timeout) {
	if (when !== "stty" || script !== "stty size </dev/hvc0") return must.call(this, script, user, timeout);
	await resize(this);
	const guest = await must.call(this, script, user, timeout);
	console.log("Guest TTY and current screen", guest, await readSize(this));
	assert.equal(guest, await readSize(this));
	return guest;
};

const type = Tab.prototype.type;
Tab.prototype.type = async function (line) {
	if (when === "query" && line.includes("stty -echo -icanon")) await resize(this);
	return type.call(this, line);
};

await import("../prompt.ts");
