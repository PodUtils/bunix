// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("Linux publishes the written descriptor on both staging paths", { skip: process.platform !== "linux" }, () => {
	const home = mkdtempSync(join(tmpdir(), "desktop-publish-")), bin = join(home, "publish");
	try {
		execFileSync("cc", ["-Wall", "-Wextra", "-o", bin, "publish.c", "../guest/files.c", "-Wl,--wrap=openat,--wrap=linkat"], { cwd: import.meta.dirname });
		execFileSync(bin, [], { cwd: home, env: { ...process.env, HOME: home }, stdio: "pipe" });
		assert.deepEqual(readdirSync(join(home, "Downloads")).sort(), ["photo (2).bin", "photo.bin"]);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});
