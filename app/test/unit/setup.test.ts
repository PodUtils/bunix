// SPDX-License-Identifier: 0BSD
// The parts of setup that need no page: the recipe, the catalogue, the words of the PC.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Feature, Release, System } from "../../src/release.ts";
import { early, addedBytes, costOf, machineName, partsFor, seconds, withoutLine } from "../../src/setup/catalog.ts";
import { choose, closure, without } from "../../src/setup/choices.ts";
import { fullTag, guessKeyboard, linuxLocale, zoneName } from "../../src/setup/locale.ts";
import { fit, goodName, hostName, memorySizes, parseRecipe, PLAIN, recommended, type Settings } from "../../src/setup/recipe.ts";
import { list, recipeWords, time } from "../../src/setup/words.ts";

const d = (n: number) => String(n).padStart(64, "0"), usual: Settings = { name: "", title: "", language: "en-US", keyboard: "us", zone: "Europe/Berlin", memoryMiB: null, diskGiB: null };
const feature = (x: Partial<Feature>): Feature => ({ group: "daily", needs: [], packages: [], layer: null, packs: [], bytes: 10, space: 30, seconds: 5, ...x });
const debian = {
	title: "Debian", version: "13.8", kernel: d(1), runtime: d(2), image: d(3), golden: null, packs: [], desktop: { part: d(4), module: "x", memoryMiB: 1024 }, memoryMiB: 384, diskGiB: 32,
	features: { desktop: feature({ recommended: true, layer: d(5), bytes: 0 }), browser: feature({ recommended: true, needs: ["desktop"] }), python: feature({ group: "code" }) },
} as unknown as System;
const release = { format: 1, system: "debian", systems: { debian, bare: { ...debian, features: undefined } }, parts: Object.fromEntries([1, 2, 3, 4, 5].map((n) => [d(n), { bytes: 100 * n }])) } as unknown as Release;
const all = debian.features!;

test("a feature brings what it needs, and takes along what needs it", () => {
	assert.deepEqual(closure(all, ["browser"]), ["desktop", "browser"]);
	assert.deepEqual(closure(all, ["browser", "desktop", "nothing"]), ["desktop", "browser"]);
	assert.deepEqual(without(all, ["desktop", "browser", "python"], "desktop"), ["python"]);
	const ring = { a: feature({ needs: ["b"] }), b: feature({ needs: ["a"] }) };
	assert.deepEqual(closure(ring, ["a"]).sort(), ["a", "b"]);
});

test("the cost has each part once, and a layer is no package", () => {
	assert.deepEqual(partsFor(debian, ["desktop"]), [d(1), d(2), d(3), d(4), d(5)]);
	const c = costOf(release, { system: "debian", features: ["desktop", "browser"] });
	assert.equal(c.parts, 1500);
	assert.equal(c.packages, 10);
	assert.equal(addedBytes(release, { system: "debian", features: [] }, "browser"), 910);
	assert.equal(addedBytes(release, { system: "debian", features: ["desktop", "browser"] }, "browser"), 10);
	assert.equal(seconds(c, null, 1), null);
	assert.equal(Math.round(seconds(c, 151, 2)! - c.work * 2), 10);
});

test("a reload keeps the names that the user typed, and never a command", () => {
	const draft = { format: 1, system: "debian", features: [], settings: usual, packages: ["firefox-esr", "mc:arm64", "firefox-esr", "bad name", "gone-", 7], commands: ["date"] };
	assert.deepEqual(parseRecipe(draft, usual), { format: 1, system: "debian", features: [], settings: usual, packages: ["firefox-esr", "mc:arm64"] });
	assert.ok(!Object.hasOwn(parseRecipe({ ...draft, packages: undefined }, usual)!, "packages"));
});

test("the price beside a program is what a tick adds", () => {
	// Two programs that share a package, and the bundle of both, which has it once.
	const shared = { writer: feature({ packages: ["w"], bytes: 36 }), calc: feature({ packages: ["c"], bytes: 36 }), office: feature({ packages: ["w", "c"], bytes: 53 }) };
	const r = { ...release, systems: { debian: { ...debian, features: shared } } }, price = (features: string[], id: string) => addedBytes(r, { system: "debian", features }, id);
	assert.deepEqual([price([], "calc"), price(["writer"], "calc"), price(["office"], "calc"), price([], "office")], [36, 17, 17, 53]);
});

test("a page without a relay offers only what is in the release", () => {
	const packages = { ...all, python: feature({ packages: ["python3"] }), browser: feature({ needs: ["desktop"], packages: ["firefox"] }), mail: feature({ needs: ["browser"], layer: d(5) }) };
	const r = withoutLine({ ...release, systems: { debian: { ...debian, features: packages } } });
	assert.deepEqual(Object.keys(r.systems.debian!.features!), ["desktop"], "also not what needs a package of another one");
});

test("the name of a machine says what it is", () => {
	const name = (features: string[]) => machineName(release, { system: "debian", features });
	assert.deepEqual([[], ["python"], ["desktop", "python"]].map(name), ["bunix-debian-13.8-terminal", "bunix-debian-13.8-dev", "bunix-debian-13.8-desktop"]);
});

test("the recommended recipe", () => {
	assert.deepEqual(recommended(release, usual, 8).features, ["desktop", "browser"]);
	assert.deepEqual(recommended(release, usual, null).features, ["desktop", "browser"]);
	for (const gib of [2, 4]) {
		assert.deepEqual(recommended(release, usual, gib).features, [], "a small PC gets the terminal");
		assert.deepEqual(choose(all, [], "desktop", true), ["desktop"], "the desktop is still available");
	}
	assert.deepEqual(recommended({ ...release, system: "bare" }, usual, 8).features, []);
});

test("a recipe from outside is checked", () => {
	for (const no of [null, undefined, 1, "x", [], {}, { format: 2, system: "debian", features: [] }, { format: 1, system: "debian", features: [1] }, { format: 1, system: "../x", features: [] },
		{ format: 1, system: "debian", features: ["https://x"] }, { format: 1, system: "debian", features: Array(65).fill("a") }]) assert.equal(parseRecipe(no), null, JSON.stringify(no));
	assert.deepEqual(parseRecipe({ format: 1, system: "debian", features: [] })!.settings, PLAIN);
	const bad = { name: "a:b", title: "a\nb", language: "$(id)", keyboard: "de; id", zone: "../../etc/passwd", memoryMiB: 1e9, diskGiB: "x" };
	assert.deepEqual(parseRecipe({ format: 1, system: "debian", features: ["python", "python"], settings: bad, more: 1 }, usual), { format: 1, system: "debian", features: ["python"], settings: { ...usual, memoryMiB: 3584 } });
	const mine = { ...usual, name: "Jürgen", keyboard: "ch:fr", language: "sr-Latn-RS", zone: "America/Argentina/Buenos_Aires", diskGiB: 64 };
	assert.deepEqual(parseRecipe({ format: 1, system: "x", features: [], settings: mine }, usual)!.settings, mine);
	assert.deepEqual(fit({ format: 1, system: "gone", features: ["office", "browser"], settings: usual }, release), { format: 1, system: "debian", features: ["desktop", "browser"], settings: usual });
	assert.deepEqual(fit({ format: 1, system: "bare", features: ["browser"], settings: usual }, release).features, []);
});

test("names", () => {
	assert.ok(goodName("") && goodName("Anna Berg") && !goodName("a:b") && !goodName("a\nb") && !goodName("x".repeat(65)));
	for (const [title, host] of [["", "bunix"], ["Für die Schule!", "fur-die-schule"], ["12", "bunix"], ["$(reboot)", "reboot"], ["x".repeat(60), "x".repeat(40)], ["実験", "bunix"]] as const) assert.equal(hostName(title), host, title);
});

test("memory: at most half of the PC, and the usual size always", () => {
	assert.deepEqual(memorySizes(debian, ["desktop"], 4), { usual: 1024, all: [512, 768, 1024, 1536, 2048] });
	assert.equal(memorySizes(debian, [], 8).usual, 384);
	const heavy = { ...debian, features: { ...debian.features, big: { ...Object.values(debian.features!)[0]!, memoryMiB: 1536 } } };
	assert.equal(memorySizes(heavy, ["desktop", "big"], 8).usual, 1536, "a program can need more");
	assert.deepEqual(memorySizes(debian, ["desktop"], 1).all, [512, 768, 1024]);
	assert.equal(Math.max(...memorySizes(debian, ["desktop"], 64).all), 3072);
});

test("language, keyboard, time zone", () => {
	assert.equal(fullTag("de"), "de-DE");
	assert.equal(fullTag("zh-Hant"), "zh-TW");
	assert.equal(fullTag("!"), "en-US");
	assert.equal(linuxLocale("de-AT"), "de_AT.UTF-8");
	const keys = (x: Record<string, string>) => new Map(Object.entries(x)), us = { KeyQ: "q", KeyY: "y", Semicolon: ";" };
	assert.equal(guessKeyboard("de", null), "de");
	assert.equal(guessKeyboard("de-AT", keys({ KeyQ: "q", KeyY: "z", Semicolon: "ö", Minus: "ß" })), "at");
	assert.equal(guessKeyboard("de-DE", keys(us)), "us", "a German with an American keyboard");
	assert.equal(guessKeyboard("pl-PL", keys(us)), "pl", "Polish keys look American");
	assert.equal(guessKeyboard("en-US", keys({ KeyQ: "a", KeyW: "z" })), "fr");
	assert.equal(guessKeyboard("es-CO", null), "latam");
	assert.equal(guessKeyboard("en-GB", keys({ ...us, Backslash: "#", Quote: "'", IntlBackslash: "\\" })), "gb");
	assert.equal(zoneName("Asia/Calcutta"), "Asia/Kolkata");
});

test("words", () => {
	assert.deepEqual([10, 60, 100, 290, 700, 3300, 3700, 9000].map(time), ["less than a minute", "about a minute", "about 2 minutes", "about 5 minutes", "about 10 minutes", "about an hour", "about an hour", "about 2.5 hours"]);
	assert.equal(list(["a", "b", "c"]), "a, b and c");
	assert.equal(recipeWords("Debian", ["desktop", "browser"]), "Debian with a desktop and a web browser");
	assert.equal(recipeWords("Debian", []), "Debian");
});

test("the last use of a machine in words", async () => {
	const { lastUsed, titleOf } = await import("../../src/home.ts"), now = new Date(2026, 11, 23, 0, 30).getTime(), at = (d: number, hour: number) => new Date(2026, 11, d, hour, 5).getTime();
	assert.equal(lastUsed(at(23, 0), now, "en-GB"), "Last used today at 0:05");
	assert.equal(lastUsed(at(22, 23), now, "en-GB"), "Last used yesterday at 23:05");
	assert.equal(lastUsed(at(3, 9), now, "en-GB"), "Last used 3 Dec 2026");
	const r = { id: "ab".repeat(16), system: "debian" } as never;
	assert.equal(titleOf(r), "debian ababab");
	assert.equal(titleOf({ ...(r as object), name: "bunix-debian-13.8-dev", title: "School" } as never), "School");
});

test("before the first start come the first bytes of the image and its last piece, and of all else everything", () => {
	const image = { role: "image" as const, need: "offline" as const, files: ["a"], digest: d(1), bytes: 10_300, piece: 1000 };
	assert.deepEqual([early({ ...image, first: 2500 }), early({ ...image, first: 10_200 }), early(image), early({ ...image, role: "layer", first: 2500 })], [2800, 10_300, 10_300, 10_300]);
});
