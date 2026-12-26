// SPDX-License-Identifier: 0BSD
// Run on Linux with node --test app/test/repair-scope.ts.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Machine } from "../../mem/src/machine.ts";
import { unfinished } from "../src/setup/left.ts";

test("a failed dpkg query cannot confirm that all packages are whole", async (t) => {
	const bin = mkdtempSync(join(tmpdir(), "query-"));
	t.after(() => rmSync(bin, { recursive: true, force: true }));
	writeFileSync(join(bin, "dpkg-query"), "#!/bin/sh\necho 'cannot read the package database' >&2\nexit 2\n", { mode: 0o755 });
	const machine = { async exec({ file, args }: { file: string; args: string[] }) {
		const r = spawnSync(file, args, { env: { PATH: bin + ":/usr/bin:/bin" }, encoding: "utf8", timeout: 10_000 });
		return { exitCode: r.status, stdout: r.stdout, stderr: r.stderr };
	} };
	await assert.rejects(unfinished(machine as Machine));
});

test("an empty guest reply cannot confirm a package change", async () => {
	const machine = { exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }) };
	await assert.rejects(unfinished(machine as unknown as Machine), /did not confirm/);
});
