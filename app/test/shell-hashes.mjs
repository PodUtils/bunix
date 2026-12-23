// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createContext, runInContext } from "node:vm";

const dir = process.argv[2];
if (!dir) throw new Error("Pass the directory of the built site.");
const { build, shell } = JSON.parse(readFileSync(join(dir, "site.json")));
const tables = [];
const context = createContext({
	URL, registration: { scope: "https://site.example/" }, addEventListener() {},
	entry: `p/${build}/app.js`,
	record: entries => tables.push(new Map(entries)),
});
// Read the table when the built worker creates its URL map.
runInContext(`const entries = Object.entries;
	Object.entries = value => {
		const pairs = entries(value);
		if (Object.hasOwn(value, entry)) record(pairs);
		return pairs;
	};`, context);
runInContext(readFileSync(join(dir, "sw.js"), "utf8"), context, { timeout: 1000 });
assert.equal(tables.length, 1, "One shell digest table");
const expected = new Map();
for (const key of shell) {
	if (key === "config.json" || key === "releases.json") {
		assert.equal(tables[0].get(key), null);
		tables[0].delete(key);
		continue;
	}
	const bytes = readFileSync(join(dir, key === "./" ? "index.html" : key));
	expected.set(key, createHash("sha256").update(bytes).digest("hex"));
}
assert.deepEqual(tables[0], expected);
console.log(`Verified ${expected.size} fixed shell files.`);
