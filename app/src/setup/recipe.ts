// SPDX-License-Identifier: 0BSD
// A recipe: what a person chose in setup. A machine can be made from it again
// at any time, also from another release. It has no secret. It can come from a
// link or a file, so this is the one place that checks it.
// Setup files from outside the browser go through setup-file.ts first.

import type { Release, System } from "../release.ts";
import { memoryFor } from "./catalog.ts";
import { bundled, closure } from "./choices.ts";

export interface Settings {
	/** The name of the person, as typed. It can be empty. */
	name: string;
	/** A name of the user for this machine, for display. It can be empty: then the name says what the machine is (catalog.ts). */
	title: string;
	/** A language tag of the web, for example de-AT. */
	language: string;
	/** A keyboard layout with the names of XKB: de, or ch:fr. */
	keyboard: string;
	/** For example Europe/Berlin. */
	zone: string;
	/** Null selects the usual size. */
	memoryMiB: number | null;
	diskGiB: number | null;
}

export interface Recipe {
	format: 1;
	system: string;
	/** Ids of features. "desktop" is one of them. */
	features: string[];
	settings: Settings;
	/** Additional work that the user reviewed in a setup file. */
	packages?: string[];
	commands?: string[];
}

const plainLetters = (s: string): string => s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replaceAll("ß", "ss").replaceAll("ø", "o").replaceAll("ł", "l").replaceAll("æ", "ae").replaceAll("đ", "d");

/** The name of the machine for its own network, which a prompt shows: made from the name of the user for it. */
export const hostName = (title: string): string => {
	const h = plainLetters(title).replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").slice(0, 40).replace(/-+$/, "");
	return /[a-z]/.test(h) ? h : "bunix";
};
/** Characters that nobody sees, in a name or a command that a person reads before saying yes. */
export const hidden = /[\p{Cc}\p{Cs}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}]/u;
/** No hidden character, no ":" and no ",": they end a field of the account file. */
export const goodName = (s: string): boolean => {
	if (s.length > 64 || /[:,]/.test(s)) return false;
	// A visible emoji can contain a joiner or a presentation selector.
	return !hidden.test(s) || !hidden.test(s.replace(/\p{RGI_Emoji}\uFE0F?/gv, ""));
};
const goodId = (s: unknown): s is string => typeof s === "string" && /^[a-z][a-z0-9-]{0,31}$/.test(s);
const goodLanguage = (s: string): boolean => /^[a-z]{2,3}(-[A-Z][a-z]{3})?(-([A-Z]{2}|\d{3}))?$/.test(s);
const goodKeyboard = (s: string): boolean => /^[a-z]{2,8}(:[a-z0-9_-]{1,32})?$/.test(s);
const goodZone = (s: string): boolean => /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+){0,2}$/.test(s);

/** The usual recipe for a new user of this PC. */
export function recommended(r: Release, settings: Settings, memoryGiB: number | null): Recipe {
	const system = r.system, all = r.systems[system]!.features ?? {};
	const small = memoryGiB !== null && memoryGiB <= 4;
	const features = Object.keys(all).filter((id) => all[id]!.recommended && !(small && closure(all, [id]).includes("desktop")));
	return { format: 1, system, features: bundled(all, features), settings };
}

/** Take away what this release does not offer. What is left can be installed. */
export function fit(x: Recipe, r: Release): Recipe {
	const system = Object.hasOwn(r.systems, x.system) ? x.system : r.system, all = r.systems[system]!.features ?? {};
	return { ...x, system, features: bundled(all, x.features) };
}

const within = (n: number | null, low: number, high: number): number | null => (typeof n === "number" && Number.isFinite(n) ? Math.min(high, Math.max(low, Math.round(n))) : null);

/** Settings that name no person and no place. */
export const PLAIN: Settings = { name: "", title: "", language: "en-US", keyboard: "us", zone: "Etc/UTC", memoryMiB: null, diskGiB: null };

/** Setting order in a JSON object has no meaning. Order in the work lists does. */
export function sameRecipe(a: Recipe, b: Recipe | undefined): boolean {
	const same = (x: string[], y: string[]) => x.length === y.length && x.every((v, i) => v === y[i]);
	return !!b && a.format === b.format && a.system === b.system
		&& (Object.keys(PLAIN) as (keyof Settings)[]).every((key) => a.settings[key] === b.settings?.[key])
		&& Array.isArray(b.features) && same(a.features, b.features)
		&& same(a.packages ?? [], b.packages ?? []) && same(a.commands ?? [], b.commands ?? []);
}

/** A trailing minus asks apt to remove a package. The guest refuses it too. */
export function packageName(s: string): boolean {
	return !s.endsWith("-") && /^[a-zA-Z0-9][a-zA-Z0-9@+._-]*(?::[a-z0-9][a-z0-9-]*)?$/.test(s);
}

/** Recover the choices of the wizard from a local draft, also the names that the user typed. Shell lines enter
 * the wizard only through the setup-file review. */
export function parseRecipe(from: unknown, usual: Settings = PLAIN): Recipe | null {
	const x = from as Partial<Recipe> | null;
	if (typeof x !== "object" || !x || x.format !== 1 || !goodId(x.system) || !Array.isArray(x.features) || x.features.length > 64 || !x.features.every(goodId)) return null;
	const s = (typeof x.settings === "object" && x.settings ? x.settings : {}) as Partial<Settings>;
	const packages = Array.isArray(x.packages) ? [...new Set(x.packages.filter((n): n is string => typeof n === "string" && packageName(n)))].slice(0, 200) : [];
	const take = (k: "name" | "title" | "language" | "keyboard" | "zone", good: (v: string) => boolean): string => (typeof s[k] === "string" && good(s[k]) ? s[k] : usual[k]);
	return {
		format: 1, system: x.system, features: [...new Set(x.features)],
		settings: {
			name: take("name", goodName).trim(), title: take("title", goodName).trim(), language: take("language", goodLanguage), keyboard: take("keyboard", goodKeyboard), zone: take("zone", goodZone),
			memoryMiB: within(s.memoryMiB ?? null, 256, 3584), diskGiB: within(s.diskGiB ?? null, 4, 1024),
		},
		...(packages.length ? { packages } : {}),
	};
}

/** The most memory of the PC that Linux may take: half of it. The kernel has addresses for less than 4 GiB. */
export function memorySizes(p: System, features: string[], memoryGiB: number | null): { usual: number; all: number[] } {
	const usual = memoryFor(p, features), most = Math.max(usual, Math.min(3584, (memoryGiB ?? 8) * 512));
	return { usual, all: [...new Set([usual, 512, 768, 1024, 1536, 2048, 3072])].filter((n) => n >= Math.min(usual, 512) && n <= most).sort((a, b) => a - b) };
}
