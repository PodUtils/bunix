// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { drop, prune } from "./leftovers.ts";

const dead = () => spawnSync(process.execPath, ["-e", ""]).pid;

test("only old profiles of tests that ended go, and the newest three stay", (t) => {
	const root = mkdtempSync(join(tmpdir(), "bunix-left-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const pid = dead(), hour = Date.now() / 1000 - 3600;
	const make = (name: string, at: number) => {
		mkdirSync(join(root, name, "Default"), { recursive: true });
		writeFileSync(join(root, `${name}.profile`), "");
		for (const f of [join(root, name, "Default"), join(root, name), join(root, `${name}.profile`)]) utimesSync(f, at, at);
	};
	for (let i = 1; i <= 5; i++) make(`e2e-case${i}-${pid}`, hour + i);
	make(`e2e-case1-${pid}-2`, hour);
	writeFileSync(join(root, `e2e-case2-${pid}-whole.bunix`), "x");
	utimesSync(join(root, `e2e-case2-${pid}-whole.bunix`), hour, hour);
	make(`again-kill-${process.pid}`, hour);
	make(`e2e-now-${pid}`, Date.now() / 1000);
	for (const n of ["plant", `debian-${pid}`, `debian-${pid}.8-4cae`]) mkdirSync(join(root, n));
	for (const n of ["plant", `debian-${pid}`, `debian-${pid}.8-4cae`]) utimesSync(join(root, n), hour - 1000, hour - 1000);
	prune(root);
	assert.deepEqual(readdirSync(root).filter((n) => !n.endsWith(".profile")).sort(), [`debian-${pid}`, `debian-${pid}.8-4cae`, `again-kill-${process.pid}`, ...[3, 4, 5].map((i) => `e2e-case${i}-${pid}`), `e2e-now-${pid}`, "plant"].sort());
});

test("a test that passed removes its own profile and the files beside it, and no other one", (t) => {
	const root = mkdtempSync(join(tmpdir(), "bunix-left-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	for (const n of ["e2e-open-77", "e2e-open-77-2", "e2e-open-777", "e2e-openx-77", "keep"]) mkdirSync(join(root, n, "a"), { recursive: true });
	for (const n of ["e2e-open-77.img", "e2e-open-77-small.bunix"]) writeFileSync(join(root, n), "x");
	drop(join(root, "e2e-open-77"));
	assert.deepEqual(readdirSync(root).sort(), ["e2e-open-777", "e2e-openx-77", "keep"]);
	assert.throws(() => drop(root + "/"), /not the profile/);
});
