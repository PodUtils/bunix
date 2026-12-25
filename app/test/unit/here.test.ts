// SPDX-License-Identifier: 0BSD
// What a Linux has of the catalogue: Linux says it, and not only the record.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Feature, Release, System } from "../../src/release.ts";
import { look } from "../../src/setup/here.ts";

const feature = (packages: string[], needs: string[] = [], on?: string[]): Feature => ({ group: "daily", needs, packages, layer: null, packs: [], bytes: 1, space: 1, seconds: 1, ...(on ? { on } : {}) });
/** `three`: as release three has written it, without the packages of what is in a layer. */
const system = (layered: string[], three = false): System => ({
	image: "i", layered, features: {
		desktop: feature([]), browser: feature(three ? [] : ["firefox"], ["desktop"]), office: feature(three ? [] : ["writer", "calc"], ["desktop"]),
		writer: feature(["writer"], ["desktop"]), calc: feature(["calc"], ["desktop"]), "simple-look": feature([], ["desktop"], ["look"]), tools: feature(["mc"]),
	},
}) as unknown as System;
const newest = { systems: { debian: system([]) } } as unknown as Release;
const linux = (...there: string[]) => async (names: string[]) => names.filter((n) => there.includes(n));

test("a Linux with text only gets no desktop and nothing that needs one, also when the record says that it has it", async () => {
	for (const record of [[], ["desktop", "browser"], ["desktop", "browser", "simple-look"]]) for (const three of [false, true]) {
		const x = await look(system([], three), record, newest, linux());
		assert.deepEqual([Object.keys(x.all), x.has, x.stays], [["tools"], [], []], `${record}`);
		assert.deepEqual(x.never, ["desktop", "browser", "office", "writer", "calc", "simple-look"]);
	}
});

test("release three: a program that was never installed is not there, and one that never went is", async () => {
	const x = await look(system(["desktop", "browser"], true), ["desktop", "office"], newest, linux("firefox"));
	assert.deepEqual([x.has, x.stays, x.never], [["desktop", "browser"], ["desktop"], []]);
	assert.deepEqual([x.all.browser!.packages, x.all.office!.packages], [["firefox"], ["writer", "calc"]], "from the release that has tried them");
});

test("without a newer release with the same image, what is only in a layer stays, and is not offered", async () => {
	const other = { systems: { debian: { ...system([]), image: "j" } } } as unknown as Release;
	for (const n of [null, other]) {
		const x = await look(system(["desktop", "browser"], true), ["desktop", "browser"], n, linux());
		assert.deepEqual([x.has, x.stays], [["desktop", "browser"], ["desktop", "browser"]]);
		assert.deepEqual(x.never, ["office"]);
	}
});

test("a program that the user removed in the terminal has no tick, and single programs show as their bundle", async () => {
	assert.deepEqual((await look(system(["desktop"]), ["desktop", "browser", "tools"], newest, linux("firefox"))).has, ["desktop", "browser"]);
	assert.deepEqual((await look(system(["desktop"]), ["desktop", "writer", "calc"], newest, linux("writer", "calc"))).has.toSorted(), ["desktop", "office"]);
});

test("a program without the desktop that it needs can only go", async () => {
	const x = await look(system([], true), ["desktop", "writer"], newest, linux("writer"));
	assert.deepEqual([x.has, x.all.writer!.needs, Object.keys(x.all)], [["writer"], [], ["writer", "tools"]]);
});

test("when Linux does not answer, the record counts, but never for a desktop that has no layer", async () => {
	const x = await look(system([]), ["desktop", "browser", "tools"], newest, async () => null);
	assert.equal(x.has.includes("desktop"), false);
	assert.equal(x.has.includes("tools"), true);
});
