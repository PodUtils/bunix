// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";

for (const [name, file] of [
	["an interrupted cleanup keeps the printed directory usable until success is reported", "copy-state-cleanup-review.py"],
	["a checked copy follows the local path selected by the user", "copy-path-review.py"],
] as const) {
	test(name, () => {
		const result = spawnSync("python3", ["-B", path.join(import.meta.dirname, file)], { encoding: "utf8", timeout: 10_000 });
		assert.ifError(result.error);
		assert.equal(result.status, 0, result.stderr);
	});
}
