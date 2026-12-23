// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Feature, Release, System } from "../../src/release.ts";
import { PLAIN } from "../../src/setup/recipe.ts";
import { parseSetupFile, setupFile } from "../../src/setup/setup-file.ts";

const feature = (needs: string[] = [], recommended = false): Feature => ({
	group: "daily", needs, recommended, packages: [], layer: null, packs: [], bytes: 0, space: 0, seconds: 1,
});
const system = {
	memoryMiB: 512, diskGiB: 16, agent: { limits: { settings: 5, install: 60 } },
	features: { desktop: feature([], true), editor: feature(["desktop"], true) },
} as unknown as System;
const release = {
	system: "debian", systems: { debian: system, alpine: { ...system, features: { tools: feature([], true) } } },
} as unknown as Release;
const local = { ...PLAIN, zone: "Europe/Vienna", language: "de-AT", keyboard: "at" };
const read = (x: unknown, memory = 8) => parseSetupFile(JSON.stringify(x), release, local, memory);

test("omitted choices use this PC and the recommendations for the selected system", () => {
	assert.deepEqual(read({ bunix: 1 }), {
		format: 1, system: "debian", features: ["desktop", "editor"], settings: local, packages: [], commands: [],
	});
	assert.deepEqual(read({ bunix: 1 }, 2).features, []);
	assert.deepEqual(read({ bunix: 1, system: "alpine" }).features, ["tools"]);
	assert.deepEqual(read({ bunix: 1, features: [] }).features, []);
	assert.deepEqual(read({ bunix: 1, features: ["editor"] }).features, ["desktop", "editor"]);
	assert.deepEqual(read({ bunix: 1, settings: { title: "Office", diskGiB: 64 } }).settings, { ...local, title: "Office", diskGiB: 64 });
});

test("the file names each bad field or array position without substituting a default", () => {
	const cases: [unknown, string][] = [
		[[], "$"], [null, "$"], [{}, "$.bunix"], [{ bunix: 2 }, "$.bunix"],
		[{ bunix: 1, package: [] }, "$.package"], [{ bunix: 1, system: "gone" }, "$.system"],
		[{ bunix: 1, system: "constructor" }, "$.system"], [{ bunix: 1, features: {} }, "$.features"],
		[{ bunix: 1, features: ["editor", "gone"] }, "$.features[1]"],
		[{ bunix: 1, settings: null }, "$.settings"], [{ bunix: 1, settings: [] }, "$.settings"],
		[{ bunix: 1, settings: { ram: 1024 } }, "$.settings.ram"],
		[{ bunix: 1, settings: { memoryMiB: "512" } }, "$.settings.memoryMiB"],
		[{ bunix: 1, settings: { diskGiB: 0 } }, "$.settings.diskGiB"],
		[{ bunix: 1, settings: { diskGiB: 16.1 } }, "$.settings.diskGiB"],
		[{ bunix: 1, settings: { name: "one\ntwo" } }, "$.settings.name"],
		[{ bunix: 1, settings: { keyboard: "missing" } }, "$.settings.keyboard"],
		[{ bunix: 1, settings: { zone: "Europe/Missing" } }, "$.settings.zone"],
		[{ bunix: 1, packages: "git" }, "$.packages"], [{ bunix: 1, packages: ["git", "-y"] }, "$.packages[1]"],
		[{ bunix: 1, packages: ["a b"] }, "$.packages[0]"], [{ bunix: 1, packages: ["git\n"] }, "$.packages[0]"],
		[{ bunix: 1, commands: [false] }, "$.commands[0]"], [{ bunix: 1, commands: ["date\nwhoami"] }, "$.commands[0]"],
		[{ bunix: 1, commands: ["date\u202e"] }, "$.commands[0]"],
	];
	for (const [file, path] of cases) {
		assert.throws(() => read(file), (e) => e instanceof Error && e.message.includes(path), JSON.stringify(file));
	}
});

test("repeated field names are errors, including escaped spellings of the same key", () => {
	for (const [input, path] of [
		['{"bunix":1,"commands":[],"comm\\u0061nds":["date"]}', "$.commands"],
		['{"bunix":1,"settings":{"name":"one","name":"two"}}', "$.settings.name"],
	] as const) assert.throws(() => parseSetupFile(input, release, local, 8), (e) => e instanceof Error && e.message.includes(path));
});

test("export uses the current programs and keeps the exact order and text of shell lines", () => {
	const commands = ["printf '%s\\n' 'café'  ", "date", "date"];
	const recipe = read({ bunix: 1, features: ["editor"], packages: ["g++", "libc6-dev"], commands });
	const file = setupFile(recipe, [], ["git", "g++"]);
	assert.deepEqual(file, { bunix: 1, system: "debian", features: [], settings: local, packages: ["g++", "libc6-dev", "git"], commands });
	assert.deepEqual(read(file).commands, commands);
	assert.deepEqual(setupFile(recipe, []).packages, ["g++", "libc6-dev"]);
	assert.deepEqual(recipe.features, ["desktop", "editor"]);
});
