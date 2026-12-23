// SPDX-License-Identifier: 0BSD
// A recipe records the choices for one Linux machine. Setup files from
// outside the browser go through setup-file.ts before becoming recipes.

import type { Release, System } from "../release.ts";
import { closure } from "./catalog.ts";

export interface Settings {
	name: string;
	title: string;
	language: string;
	keyboard: string;
	zone: string;
	/** Null selects the usual size. */
	memoryMiB: number | null;
	diskGiB: number | null;
}

export interface Recipe {
	format: 1;
	system: string;
	features: string[];
	settings: Settings;
	/** Additional work that the user reviewed in a setup file. */
	packages?: string[];
	commands?: string[];
}

const plainLetters = (s: string): string => s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replaceAll("ß", "ss").replaceAll("ø", "o").replaceAll("ł", "l").replaceAll("æ", "ae").replaceAll("đ", "d");

export const hostName = (title: string): string => {
	const h = plainLetters(title).replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").slice(0, 40).replace(/-+$/, "");
	return /[a-z]/.test(h) ? h : "bunix";
};
export const goodName = (s: string): boolean => s.length <= 64 && !/[\p{Cc}:,]/u.test(s);
const goodId = (s: unknown): s is string => typeof s === "string" && /^[a-z][a-z0-9-]{0,31}$/.test(s);
const goodLanguage = (s: string): boolean => /^[a-z]{2,3}(-[A-Z][a-z]{3})?(-([A-Z]{2}|\d{3}))?$/.test(s);
const goodKeyboard = (s: string): boolean => /^[a-z]{2,8}(:[a-z0-9_-]{1,32})?$/.test(s);
const goodZone = (s: string): boolean => /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+){0,2}$/.test(s);

export function recommended(r: Release, settings: Settings, memoryGiB: number | null): Recipe {
	const system = r.system, all = r.systems[system]!.features ?? {};
	const small = memoryGiB !== null && memoryGiB < 4;
	const features = Object.keys(all).filter((id) => all[id]!.recommended && !(small && closure(all, [id]).includes("desktop")));
	return { format: 1, system, features: closure(all, features), settings };
}

export function fit(x: Recipe, r: Release): Recipe {
	const system = Object.hasOwn(r.systems, x.system) ? x.system : r.system, all = r.systems[system]!.features ?? {};
	return { ...x, system, features: closure(all, x.features.filter((id) => Object.hasOwn(all, id))) };
}

const within = (n: number | null, low: number, high: number): number | null => (typeof n === "number" && Number.isFinite(n) ? Math.min(high, Math.max(low, Math.round(n))) : null);

export const PLAIN: Settings = { name: "", title: "", language: "en-US", keyboard: "us", zone: "Etc/UTC", memoryMiB: null, diskGiB: null };

/** Setting order in a JSON object has no meaning. Order in the work lists does. */
export function sameRecipe(a: Recipe, b: Recipe | undefined): boolean {
	const same = (x: string[], y: string[]) => x.length === y.length && x.every((v, i) => v === y[i]);
	return !!b && a.format === b.format && a.system === b.system
		&& (Object.keys(PLAIN) as (keyof Settings)[]).every((key) => a.settings[key] === b.settings?.[key])
		&& Array.isArray(b.features) && same(a.features, b.features)
		&& same(a.packages ?? [], b.packages ?? []) && same(a.commands ?? [], b.commands ?? []);
}

/** Recover ordinary wizard choices from a local draft. Extra packages and
 * shell lines enter the wizard only through the setup-file review. */
export function parseRecipe(from: unknown, usual: Settings = PLAIN): Recipe | null {
	const x = from as Partial<Recipe> | null;
	if (typeof x !== "object" || !x || x.format !== 1 || !goodId(x.system) || !Array.isArray(x.features) || x.features.length > 64 || !x.features.every(goodId)) return null;
	const s = (typeof x.settings === "object" && x.settings ? x.settings : {}) as Partial<Settings>;
	const take = (k: "name" | "title" | "language" | "keyboard" | "zone", good: (v: string) => boolean): string => (typeof s[k] === "string" && good(s[k]) ? s[k] : usual[k]);
	return {
		format: 1, system: x.system, features: [...new Set(x.features)],
		settings: {
			name: take("name", goodName).trim(), title: take("title", goodName).trim(), language: take("language", goodLanguage), keyboard: take("keyboard", goodKeyboard), zone: take("zone", goodZone),
			memoryMiB: within(s.memoryMiB ?? null, 256, 3584), diskGiB: within(s.diskGiB ?? null, 4, 1024),
		},
	};
}

export function memorySizes(p: System, desktop: boolean, memoryGiB: number | null): { usual: number; all: number[] } {
	const usual = Math.max(p.memoryMiB, desktop ? p.desktop?.memoryMiB ?? 0 : 0), most = Math.max(usual, Math.min(3584, (memoryGiB ?? 8) * 512));
	return { usual, all: [...new Set([usual, 512, 768, 1024, 1536, 2048, 3072])].filter((n) => n >= Math.min(usual, 512) && n <= most).sort((a, b) => a - b) };
}
