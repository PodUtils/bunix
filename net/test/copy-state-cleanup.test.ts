// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";

test("an interrupted cleanup keeps the printed directory usable until success is reported", () => {
	const script = path.join(import.meta.dirname, "copy-state-cleanup-review.py");
	const result = spawnSync("python3", ["-B", script], { encoding: "utf8", timeout: 10_000 });
	assert.ifError(result.error);
	assert.equal(result.status, 0, result.stderr);
});
