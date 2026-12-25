// SPDX-License-Identifier: 0BSD
// The planted faults fit the sources, and the cases that must find them are there.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { FAULTS } from "../faults.ts";

const text = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

test("each planted fault changes one place of the sources", () => {
	for (const [i, f] of FAULTS.entries()) assert.equal(text(f.file).split(f.from).length - 1, 1, `fault ${i + 1}, ${f.what}: how often its text is in ${f.file}`);
});

test("each planted fault has its case", () => {
	for (const { what, test: [file, name] } of FAULTS) {
		const source = text(`app/test/${file}`);
		// survive.ts has ways, and no cases.
		if (name) assert.ok(new RegExp(`^\\t${name}: \\{|"${name}"`, "m").test(source), `${what}: ${file} has no case ${name}`);
	}
});
