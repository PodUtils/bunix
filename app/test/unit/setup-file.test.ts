// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { CodedError } from "../../../mem/src/codes.ts";
import type { Feature, Release, System } from "../../src/release.ts";
import type { Estimate } from "../../src/setup/estimate.ts";
import { PLAIN, sameRecipe, type Recipe, type Settings } from "../../src/setup/recipe.ts";
import { Runner, type Work } from "../../src/setup/run.ts";
import { parseSetupFile, setupFile } from "../../src/setup/setup-file.ts";
import { newSetup } from "../../src/setup/state.ts";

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

test("a package that has a box on the page is that feature", () => {
	const mc = { ...system, features: { ...system.features, tools: { ...feature(), packages: ["mc"] } } } as System, r = { ...release, systems: { debian: mc } } as Release;
	const { features, packages } = parseSetupFile(JSON.stringify({ bunix: 1, features: [], packages: ["mc", "git"] }), r, local, 8);
	assert.deepEqual([features, packages], [["tools"], ["git"]]);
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

test("a time zone in any case, or with an old name, is the one that Linux has a file for", () => {
	for (const [from, to] of [["europe/london", "Europe/London"], ["US/Pacific", "America/Los_Angeles"], ["Asia/Kolkata", "Asia/Kolkata"], ["utc", "Etc/UTC"]]) assert.equal(read({ bunix: 1, settings: { zone: from } }).settings.zone, to);
});

test("a visible emoji in a machine or user name survives exporting and reading the recipe", () => {
	for (const value of ["Café", "Study ☕️", "Work 👩‍💻"]) {
		const recipe = { ...read({ bunix: 1 }), settings: { ...local, title: value, name: value } };
		assert.deepEqual(read(setupFile(recipe, [])).settings, recipe.settings);
	}
	for (const key of ["name", "title"]) {
		assert.throws(() => read({ bunix: 1, settings: { [key]: "a\u200bb" } }), new RegExp(`settings\\.${key}`));
	}
});

test("repeated field names are errors, including escaped spellings of the same key", () => {
	for (const [input, path] of [
		['{"bunix":1,"commands":[],"comm\\u0061nds":["date"]}', "$.commands"],
		['{"bunix":1,"settings":{"name":"one","name":"two"}}', "$.settings.name"],
	] as const) assert.throws(() => parseSetupFile(input, release, local, 8), (e) => e instanceof Error && e.message.includes(path));
});

test("two first visits share only the same resolved recipe", () => {
	const a = read({ bunix: 1, packages: ["git", "make"], commands: ["date", "pwd"] });
	assert.equal(sameRecipe(a, undefined), false);
	assert.equal(sameRecipe(a, structuredClone(a)), true);
	const reordered = Object.fromEntries(Object.entries(a.settings).reverse()) as Settings;
	assert.equal(sameRecipe(a, { ...a, settings: reordered }), true);
	const empty = read({ bunix: 1 });
	assert.equal(sameRecipe(empty, { ...empty, packages: undefined, commands: undefined }), true);
	const changes: Partial<Recipe>[] = [
		{ system: "alpine" }, { features: ["desktop"] }, { packages: ["make", "git"] },
		{ commands: ["pwd", "date"] }, { commands: ["date", "pwd", "pwd"] },
	];
	for (const change of changes) assert.equal(sameRecipe(a, { ...a, ...change }), false, JSON.stringify(change));
	const other: Settings = { title: "Work", name: "User", language: "en-US", keyboard: "us", zone: "Etc/UTC", memoryMiB: 768, diskGiB: 64 };
	for (const [key, value] of Object.entries(other)) {
		assert.equal(sameRecipe(a, { ...a, settings: { ...a.settings, [key]: value } }), false, key);
	}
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

function visits() {
	const recipe = read({ bunix: 1, features: ["desktop"], packages: ["git", "make"], commands: ["date", "date", "pwd"] });
	const order: string[] = [], items: string[] = [], questions: string[] = [];
	let record = newSetup(recipe);
	const pc = {
		order, items, questions, get record() { return record; },
		at: (_op: string, _stop: AbortController) => {},
		write: () => {},
		ask: (code: string): "again" => { throw new Error(`unexpected question: ${code}`); },
		async visit() {
			const stop = new AbortController();
			const item = async (op: string) => {
				order.push(op);
				items.push(op);
				pc.at(op, stop);
			};
			const work = {
				async load() {}, async start() {}, async settings() { order.push("settings"); },
				async install(id: string) { order.push(`feature ${id}`); return []; },
				installPackage: (name: string) => item(`package ${name}`),
				command: (line: string) => item(`command ${line}`),
				async check() { order.push("check"); }, async try(id: string) { order.push(`try ${id}`); },
				async save() { order.push("save"); }, async reopen() { order.push("open"); return true; },
				async keep(next: typeof record) { pc.write(); record = structuredClone(next); },
			} satisfies Work;
			await new Runner({
				work, record: structuredClone(record), stop: stop.signal, pause: async () => {},
				estimate: { loaded() {}, begin: () => () => {}, part: () => 0, left: () => null } as unknown as Estimate,
				view: {
					state() {}, bytes() {}, total() {}, feature() {}, waits() {}, log() {},
					ask: async (f) => { questions.push(f.code); return pc.ask(f.code); },
				},
			}).run();
		},
	};
	return pc;
}

const items = ["package git", "package make", "command date", "command date", "command pwd"];

test("packages follow features and the shell lines run in order before the final save", async () => {
	const pc = visits();
	await pc.visit();
	assert.deepEqual(pc.order, ["settings", "feature desktop", ...items.slice(0, 2), "check", "try desktop", ...items.slice(2), "save", "open"]);
	assert.equal(pc.record.state, "ready");
});

test("a kill at each package or command replays only that position and later work", async () => {
	for (let i = 0; i < items.length; i++) {
		const pc = visits();
		pc.at = (_, stop) => { if (pc.items.length === i + 1) stop.abort(new Error("power cut")); };
		await assert.rejects(pc.visit(), /power cut/);
		assert.deepEqual(pc.items, items.slice(0, i + 1));
		pc.at = () => {};
		await pc.visit();
		assert.deepEqual(pc.items.slice(i + 1), items.slice(i), `cut during item ${i + 1}`);
	}
});

test("a full record drive after a command retries only the write", async () => {
	const pc = visits();
	let full = false;
	pc.at = (op) => { full = op === "command pwd"; };
	pc.write = () => { if (full) throw new CodedError("disk-full", "record"); };
	pc.ask = () => { full = false; return "again"; };
	await pc.visit();
	assert.deepEqual(pc.questions, ["disk-full"]);
	assert.deepEqual(pc.items, items);
});

test("a command that exits with an error needs consent before it runs again", async () => {
	const pc = visits();
	pc.at = (op) => { if (op === "command date") throw new CodedError("guest-refused", "exit 1"); };
	pc.ask = () => { throw new Error("user has not chosen to retry"); };
	await assert.rejects(pc.visit(), /user has not chosen to retry/);
	assert.deepEqual(pc.items, items.slice(0, 3));
});
