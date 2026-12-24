// SPDX-License-Identifier: 0BSD
// The catalogue: its rules, and that all systems and the page agree on it.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { bundled, CATALOG, choose, closure, conflict, entry, featureOf, finds, notHere, rivals, rowsOf, singles, type Offered } from "../../src/setup/choices.ts";

const systems = join(import.meta.dirname, "../../systems"), { entries, groups } = CATALOG;
const how = Object.fromEntries(readdirSync(systems, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => [d.name, JSON.parse(readFileSync(join(systems, d.name, "features.json"), "utf8")) as Record<string, { packages: string[]; check?: string[]; on?: string[]; off?: string[] }>]));
/** As the build joins them. */
const offered = (system: string): Offered => Object.fromEntries(Object.keys(how[system]!).map((id) => [id, { needs: entry(id)!.needs ?? [] }]));
const all = offered("debian");

test("each entry has its words, and names only what is there", () => {
	const ids = Object.keys(entries);
	for (const [id, e] of Object.entries(entries)) {
		assert.match(id, /^[a-z][a-z0-9-]{0,31}$/);
		assert.ok(groups[e.group], `${id}: the group ${e.group}`);
		assert.ok(e.title && (e.line || ids.some((x) => entries[x]!.one && Object.hasOwn(entries[x]!.one!, id))), `${id}: words`);
		assert.doesNotMatch(e.title + e.line, /[<>&]|\p{Extended_Pictographic}/u, id);
		for (const x of [...e.needs ?? [], ...e.not ?? [], ...e.of ?? [], ...Object.keys(e.one ?? {}).filter(Boolean)]) assert.ok(ids.includes(x), `${id} names ${x}`);
		assert.ok(Object.values(how).some((f) => Object.hasOwn(f, id)) || e.one || e.at, `${id}: no system can do it`);
		for (const x of e.of ?? []) assert.ok(!entries[x]!.of, `${id}: a bundle in a bundle`);
	}
});

test("what a system does has a test, and what it switches on it can switch off", () => {
	for (const [system, features] of Object.entries(how)) for (const [id, f] of Object.entries(features)) {
		assert.ok(entry(id), `${system}: ${id} has no words`);
		assert.ok(f.check?.length, `${system}: ${id} has no test`);
		assert.equal(!f.on, !f.off, `${system}: ${id}`);
		for (const x of entry(id)!.of ?? []) for (const p of features[x]?.packages ?? []) assert.ok(f.packages.includes(p), `${system}: ${id} does not bring ${p} of ${x}`);
	}
});

test("a bundle and its single things are the same choice", () => {
	assert.deepEqual(choose(all, [], "writer", true), ["desktop", "writer"]);
	assert.deepEqual(choose(all, ["desktop", "writer"], "calc", true), ["desktop", "office"]);
	assert.deepEqual(choose(all, ["desktop", "office"], "desktop", false), []);
	assert.deepEqual(singles(all, ["desktop", "office"]), ["desktop", "writer", "calc"]);
	assert.deepEqual(choose(all, ["desktop", "office"], "writer", false), ["desktop", "calc"]);
	assert.deepEqual(bundled(all, ["writer", "python", "calc"]), ["desktop", "office", "python"]);
	// A system that has only the bundle.
	const { writer: _, calc: _c, ...some } = all;
	assert.deepEqual(choose(some, [], "office", true), ["desktop", "office"]);
	assert.deepEqual(choose(some, ["desktop", "office"], "office", false), ["desktop"]);
	assert.ok(rowsOf(some, true).some((g) => g.rows.some((r) => r.id === "office")));
});

test("one of several: a second one takes the place of the first", () => {
	assert.deepEqual(rivals("shell-zsh"), ["shell-fish"]);
	const zsh = choose(all, [], "shell-zsh", true);
	assert.deepEqual(zsh, ["zsh", "shell-zsh"]);
	assert.deepEqual(choose(all, zsh, "shell-fish", true), ["zsh", "fish", "shell-fish"], "the program stays, only the choice moves");
	assert.deepEqual(choose(all, zsh, "zsh", false), []);
	assert.equal(conflict(zsh), null);
	assert.deepEqual(conflict([...zsh, "fish", "shell-fish"]), ["shell-zsh", "shell-fish"]);
});

test("a typed name is a feature only when both are the same package", () => {
	const some = { tools: { packages: ["mc"] }, python: { packages: ["python3", "python3-pip"] }, desktop: { packages: [] } };
	assert.deepEqual(["mc", "python3", "neovim"].map((n) => featureOf(some, n)), ["tools", null, null]);
});

test("the rows: the usual choices are few, and everything has each thing one time", () => {
	const ids = (everything: boolean, of = all) => rowsOf(of, everything).flatMap((g) => g.rows.map((r) => r.id));
	assert.deepEqual(ids(false), ["desktop", "browser", "office", "media", "tools", "python", "node", "code", "containers"]);
	const full = ids(true);
	assert.equal(new Set(full).size, full.length);
	assert.ok(["writer", "tools", "shell", "vim"].every((x) => full.includes(x)) && !["office", "media", "shell-zsh"].some((x) => full.includes(x)), full.join());
	const reached = new Set([...full, ...full.flatMap((x) => Object.keys(entry(x)?.one ?? {})), ...Object.keys(entries).filter((x) => entries[x]!.of)]);
	const fields = readFileSync(join(import.meta.dirname, "../../src/setup/pages.ts"), "utf8");
	for (const e of Object.values(entries)) if (e.at) assert.ok(fields.includes(`field("${e.at}"`), `no field ${e.at}`);
	assert.ok(rowsOf(all, true, () => true).at(-1)!.rows.some((r) => r.id === "pc-memory") && !full.includes("pc-memory"));
	for (const id of Object.keys(all)) assert.ok(reached.has(id), `nobody can choose ${id}`);
	assert.ok(!ids(true, { zsh: { needs: [] } }).includes("shell"), "no choice with only one way");
	assert.ok(ids(true, { strange: { needs: [] } }).includes("strange"), "a feature without words is shown too");
	assert.deepEqual(notHere(all), []);
	assert.ok(notHere(offered("alpine")).includes("desktop") && !notHere(offered("alpine")).includes("zsh"));
});

test("the search finds a program by what people call it", () => {
	const hits = (s: string) => Object.keys(all).filter((id) => finds(id, s, how.debian![id]!.packages));
	assert.ok(hits("excel").includes("calc") && hits("C++").includes("code") && hits("viewnior").includes("pictures") && hits("ZIP").includes("zip"));
	assert.deepEqual(hits("no such thing"), []);
	assert.ok(finds("shell", "bash"));
	assert.deepEqual(closure(all, ["shell-fish"]), ["fish", "shell-fish"]);
});
