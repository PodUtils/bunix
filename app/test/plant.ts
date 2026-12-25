// SPDX-License-Identifier: 0BSD
// A test that cannot fail is no test. This program puts one known fault at a
// time into a copy of the sources, builds the site from it, and runs the case
// that must find the fault. It fails if a case passes.
//   node test/plant.ts [NUMBER...]      (the variables of build.sh, TEST_WORK, and DEBS of debs.ts)
//   node test/plant.ts --list           the numbers, and what each fault is
// night.yml runs all of them each night.

import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { need } from "./chrome.ts";
import { FAULTS } from "./faults.ts";

const here = import.meta.dirname, repo = join(here, "../.."), work = need("WORK"), root = join(need("TEST_WORK"), "plant");
if (process.argv[2] === "--list") {
	for (const [i, f] of FAULTS.entries()) console.log(`${i + 1}. ${f.what}: ${f.test.join(" ")}${readFileSync(join(repo, f.file), "utf8").split(f.from).length === 2 ? "" : ` (NO LONGER FITS ${f.file})`}`);
	process.exit(0);
}
const want = process.argv.slice(2).map(Number);
let bad = 0;
for (const [i, f] of FAULTS.entries()) {
	if (want.length && !want.includes(i + 1)) continue;
	rmSync(root, { recursive: true, force: true });
	mkdirSync(join(root, "work"), { recursive: true });
	for (const part of ["app", "design", "desktop", "disk", "mem", "net", "sdk"]) cpSync(join(repo, part), join(root, part), { recursive: true, filter: (p) => !/\/(node_modules|\.work|dist)$/.test(p) });
	// The build looks up there where its inputs were made.
	cpSync(join(repo, "inputs.lock.json"), join(root, "inputs.lock.json"));
	symlinkSync(need("NODE_PATH_DIR"), join(root, "node_modules"));
	for (const n of ["sdk", "codec.wasm", "golden"]) symlinkSync(join(work, n), join(root, "work", n));
	const file = join(root, f.file), text = readFileSync(file, "utf8");
	if (text.split(f.from).length !== 2) {
		bad++;
		console.log(`NOT TRIED ${i + 1}. ${f.what}: its text is not once in ${f.file}, so this fault needs a new one`);
		continue;
	}
	writeFileSync(file, text.replace(f.from, () => f.to));
	const env = { ...process.env, WORK: join(root, "work"), OUT: join(root, "site"), TEST_WORK: join(root, "test") };
	// A unit test needs no build.
	const alone = f.test[0]!.startsWith("unit/");
	for (const step of alone ? [] : ["page", "tests"]) {
		const b = spawnSync("sh", [join(root, "app/build.sh"), step], { env, encoding: "utf8" });
		if (b.status) throw new Error(`fault ${i + 1}: the build failed\n${b.stdout}${b.stderr}`);
	}
	const t = spawnSync(process.execPath, [...(alone ? ["--test", "--test-timeout=60000"] : []), join(root, "app/test", f.test[0]!), ...f.test.slice(1)], { env, encoding: "utf8", timeout: 900_000, maxBuffer: 1 << 28 });
	const found = t.status === 1 && f.says.test(t.stdout);
	if (!found) bad++;
	const why = t.stdout.split("\n").find((l) => l.startsWith("FAIL"))?.slice(0, 160) ?? `exit ${t.status}`;
	console.log(`${found ? "found" : "NOT FOUND"} ${i + 1}. ${f.what}: ${f.test.join(" ")}: ${why}`);
}
rmSync(root, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
