// SPDX-License-Identifier: 0BSD
// A setup file can come from someone else. Check it before putting any part
// of it into the wizard. Only absent fields get defaults.

import type { Release } from "../release.ts";
import { bundled, conflict, featureOf } from "./choices.ts";
import { KEYBOARDS, realZone } from "./locale.ts";
import { goodName, hidden, recommended, type Recipe, type Settings } from "./recipe.ts";

export interface FileRecipe extends Recipe {
	packages: string[];
	commands: string[];
}

/** Check the size before reading a dropped file into memory. */
export const FILE_BYTES = 1024 * 1024;

function bad(path: string, reason: string): never {
	throw new Error(`${path}: ${reason}`);
}

function object(value: unknown, path: string, keys: readonly string[]): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) return bad(path, "expected an object");
	for (const key of Object.keys(value)) if (!keys.includes(key)) bad(field(path, key), "unknown field");
	return value as Record<string, unknown>;
}

function field(path: string, key: string): string {
	return /^[a-zA-Z][a-zA-Z0-9]*$/.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`;
}

/** JSON.parse checks the syntax but keeps only the last value for each name. */
function uniqueKeys(source: string): void {
	const scopes: { path: string; keys: Set<string> }[] = [];
	let path = "$";
	for (const token of source.matchAll(/"(?:\\.|[^"\\])*"(\s*:)?|[{}]/g)) {
		if (token[0] === "{") scopes.push({ path, keys: new Set() });
		else if (token[0] === "}") scopes.pop();
		else if (token[1]) {
			const scope = scopes.at(-1)!, key = JSON.parse(token[0].slice(0, -token[1].length)) as string;
			path = field(scope.path, key);
			if (scope.keys.has(key)) bad(path, "field appears twice");
			scope.keys.add(key);
		}
	}
}

function list(value: unknown, path: string, check: (s: string) => boolean, reason: string): string[] {
	if (!Array.isArray(value)) return bad(path, "expected an array");
	return value.map((v: unknown, i: number) => typeof v === "string" && check(v) ? v : bad(`${path}[${i}]`, reason));
}

/** A trailing minus asks apt to remove a package. The guest refuses it too. */
export function packageName(s: string): boolean {
	return !s.endsWith("-") && /^[a-zA-Z0-9][a-zA-Z0-9@+._-]*(?::[a-z0-9][a-z0-9-]*)?$/.test(s);
}

const zone = (s: string): boolean => /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+){0,2}$/.test(s) && realZone(s) !== null;

function settings(value: unknown, usual: Settings): Settings {
	const path = "$.settings", s = object(value, path, Object.keys(usual));
	const text = (key: "name" | "title" | "language" | "keyboard" | "zone", good: (v: string) => boolean) => {
		if (!Object.hasOwn(s, key)) return usual[key];
		const v = s[key];
		return typeof v === "string" && good(v) ? v : bad(field(path, key), `invalid ${key}`);
	};
	const size = (key: "diskGiB" | "memoryMiB", min: number, max: number) => {
		if (!Object.hasOwn(s, key)) return usual[key];
		const v = s[key];
		if (v === null) return null;
		return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : bad(field(path, key), `expected null or a whole number from ${min} to ${max}`);
	};
	return {
		name: text("name", goodName), title: text("title", goodName),
		language: text("language", (v) => /^[a-z]{2,3}(-[A-Z][a-z]{3})?(-([A-Z]{2}|\d{3}))?$/.test(v)),
		keyboard: text("keyboard", (v) => Object.hasOwn(KEYBOARDS, v)), zone: realZone(text("zone", zone)) ?? usual.zone,
		memoryMiB: size("memoryMiB", 256, 3584), diskGiB: size("diskGiB", 4, 1024),
	};
}

/** The features with what they need. Two that cannot stand beside each other are a mistake of the file. */
function together(all: Parameters<typeof bundled>[0], ids: string[]): string[] {
	const out = bundled(all, ids), two = conflict(out);
	return two ? bad("$.features", `"${two[0]}" and "${two[1]}" exclude each other`) : out;
}

export function parseSetupFile(source: string, release: Release, usual: Settings, memoryGiB: number | null): FileRecipe {
	if (source.length > FILE_BYTES || new TextEncoder().encode(source).length > FILE_BYTES) bad("$", "the file exceeds 1 MiB");
	let parsed: unknown;
	try {
		parsed = JSON.parse(source);
	} catch (e) {
		return bad("$", `invalid JSON. ${(e as Error).message}`);
	}
	const x = object(parsed, "$", ["bunix", "system", "features", "settings", "packages", "commands"]);
	if (x.bunix !== 1) bad("$.bunix", "expected 1");
	const system = Object.hasOwn(x, "system") ? x.system : release.system;
	if (typeof system !== "string" || !Object.hasOwn(release.systems, system)) return bad("$.system", "this system is unavailable");
	const p = release.systems[system]!, all = p.features ?? {};
	const defaults = recommended({ ...release, system }, usual, memoryGiB);
	const said = Object.hasOwn(x, "features") ? together(all, list(x.features, "$.features", (id) => Object.hasOwn(all, id), "this feature is unavailable")) : defaults.features;
	const names = Object.hasOwn(x, "packages") ? list(x.packages, "$.packages", packageName, "expected a package name") : [];
	// A package that has a box of its own is that feature, as on the page.
	const known = names.flatMap((n) => featureOf(all, n) ?? []), packages = names.filter((n) => !featureOf(all, n)), features = known.length ? together(all, [...new Set([...said, ...known])]) : said;
	const commands = Object.hasOwn(x, "commands") ? list(x.commands, "$.commands", (s) => !hidden.test(s), "expected one line without hidden or control characters") : [];
	const chosen = Object.hasOwn(x, "settings") ? settings(x.settings, usual) : { ...usual };
	if (names.length && !Object.hasOwn(p.agent.limits, "install")) bad("$.packages", "this system cannot install packages during setup");
	uniqueKeys(source);
	return { format: 1, system, features, settings: chosen, packages, commands };
}

/** Make a portable recipe with the program choices the machine has today. */
export function setupFile(recipe: Recipe & Partial<Pick<FileRecipe, "commands" | "packages">>, features: string[], manual: string[] = []) {
	return {
		bunix: 1, system: recipe.system, features: [...features], settings: { ...recipe.settings },
		packages: [...new Set([...(recipe.packages ?? []), ...manual])], commands: [...recipe.commands ?? []],
	};
}
