// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { Look } from "../../src/look.ts";
import type { MachineRecord } from "../../src/machines.ts";
import { scene } from "../../src/scene.ts";

test("opening a session during setup keeps the recipe and its completed features", () => {
	const was = scene.now;
	try {
		const recipe = { features: ["desktop", "browser", "office"] };
		const record = { system: "debian", name: "bunix-debian-13.8-desktop",
			setup: { recipe, done: { desktop: [], office: [] } } } as unknown as MachineRecord;
		new Look("").machine(record);
		assert.deepEqual(scene.now.features, recipe.features);
		assert.deepEqual(scene.now.done, ["desktop", "office"]);
	} finally {
		scene.now = was;
	}
});

test("a saved start can finish before the stage loads, and a stale idle callback stays cancelled", async t => {
	const was = scene.now;
	const dir = await mkdtemp(join(tmpdir(), "bunix-look-"));
	const events: string[] = [], idle: IdleRequestCallback[] = [];
	const globals = globalThis as typeof globalThis & { stageEvents?: string[] };
	const names = ["requestIdleCallback", "cancelIdleCallback"] as const;
	const original = names.map(name => Object.getOwnPropertyDescriptor(globals, name));
	t.after(async () => {
		scene.now = was;
		delete globals.stageEvents;
		for (const [i, name] of names.entries()) {
			if (original[i]) Object.defineProperty(globals, name, original[i]!);
			else Reflect.deleteProperty(globals, name);
		}
		await rm(dir, { recursive: true, force: true });
	});
	globals.stageEvents = events;
	globals.requestIdleCallback = fn => idle.push(fn);
	globals.cancelIdleCallback = () => {};
	await mkdir(join(dir, "scene"));
	await writeFile(join(dir, "scene/stage.js"), `
		globalThis.stageEvents.push("import");
		export class Stage {
			constructor() { globalThis.stageEvents.push("mount"); }
			away() { globalThis.stageEvents.push("away"); }
			back() {}
			end() {}
			cover() {}
		}
	`, "utf8");
	const look = new Look(pathToFileURL(dir + "/").href);
	t.mock.timers.enable({ apis: ["setTimeout"] });
	look.view("steps");
	t.mock.timers.tick(699);
	await setImmediate();
	assert.equal(events.length, 0);
	look.view("machine");
	t.mock.timers.tick(2000);
	await setImmediate();
	assert.equal(events.length, 0);
	look.view("setup");
	assert.equal(idle.length, 1);
	look.view("wait");
	idle.shift()!({} as IdleDeadline);
	await setImmediate();
	look.view("setup");
	assert.equal(idle.length, 1);
	idle.shift()!({} as IdleDeadline);
	const until = performance.now() + 2000;
	while (!events.includes("mount") && performance.now() < until) await setImmediate();
	assert.deepEqual(events, ["import", "mount"]);
	look.view("machine");
	assert.equal(events.at(-1), "away");
});
