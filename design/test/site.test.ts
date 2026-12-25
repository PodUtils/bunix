// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import test from "node:test";

test("the packer rejects an invalid piece size before reading an image", () => {
	const packer = join(import.meta.dirname, "../../app/pack.ts");
	for (const key of ["PIECE_KIB", "IMAGE_PIECE_KIB"]) {
		for (const size of ["0", "-256", "12", "unknown"]) {
			const result = spawnSync(process.execPath, [packer], {
				env: { WORK: ".", OUT: ".", [key]: size }, encoding: "utf8", timeout: 4000,
			});
			assert.ifError(result.error);
			assert.equal(result.status, 1);
			assert.match(result.stderr, new RegExp(key + " must be a positive multiple of 256 KiB"));
		}
	}
});
