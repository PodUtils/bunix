// SPDX-License-Identifier: 0BSD
// Run each fault in a new process. Each test must fail for its own assertion.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

const plants = [
	{
		file: "hold.ts",
		from: "if (!queue) return change();",
		to: "if (!queue || bytes > 0) return change();",
		message: "a write reached the disk during the hold",
	},
	{
		file: "device.ts",
		from: "return this.hold.pass(0, () => this.#flush(seq));",
		to: "void this.hold.pass(0, () => this.#flush(seq));",
		message: "a flush answered during the hold",
	},
	{
		file: "hold.ts",
		from: "for (const run of all) run();",
		to: "for (const run of all.reverse()) run();",
		message: "release changed submission order",
	},
];

if (import.meta.main) {
	const file = fileURLToPath(new URL("./hold-boundary.test.ts", import.meta.url));
	for (const [index, plant] of plants.entries()) {
		const result = spawnSync(process.execPath, [
			"--import", import.meta.url, "--test", "--test-reporter=spec",
			"--test-name-pattern=release submits", file,
		], { env: { ...process.env, BUNIX_HOLD_PLANT: String(index) }, encoding: "utf8", timeout: 30000 });
		if (result.error) throw result.error;
		const output = result.stdout + result.stderr;
		assert.equal(result.status, 1, output);
		assert.ok(output.includes(`AssertionError [ERR_ASSERTION]: ${plant.message}`), output);
		console.log(`found: ${plant.message}`);
	}
} else {
	const plant = plants[Number(process.env.BUNIX_HOLD_PLANT)];
	const target = new URL(`../../src/${plant.file}`, import.meta.url).href;
	registerHooks({
		load(url, context, next) {
			const loaded = next(url, context);
			if (url !== target) return loaded;
			const source = Buffer.from(loaded.source).toString("utf8");
			assert.equal(source.split(plant.from).length, 2, `cannot plant in ${target}`);
			return { ...loaded, source: source.replace(plant.from, plant.to) };
		},
	});
}
