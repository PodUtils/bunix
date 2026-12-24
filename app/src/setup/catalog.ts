// SPDX-License-Identifier: 0BSD
// What setup offers, and what a choice costs. All of it comes from the
// release: a feature is there only when the build has installed, started and
// checked it with its system.

import { layeredIn, requiredLayers } from "../../systems/layers.ts";
import { part, type Digest, type Feature, type FeatureGroup, type Named, type Release, type System } from "../release.ts";
import { BASE_SECONDS, SECONDS } from "./estimate.ts";
import type { Recipe } from "./recipe.ts";

export const GROUPS: FeatureGroup[] = ["daily", "code", "server"];

/** The chosen features and all that they need, each after what it needs. */
export function closure(all: Record<string, Feature>, ids: string[]): string[] {
	const out: string[] = [], add = (id: string, way: string[]) => {
		if (out.includes(id) || way.includes(id) || !Object.hasOwn(all, id)) return;
		for (const n of all[id]!.needs) add(n, [...way, id]);
		out.push(id);
	};
	for (const id of ids) add(id, []);
	return out;
}

/** The features that stay when `id` goes: without those that need it. */
export function without(all: Record<string, Feature>, ids: string[], id: string): string[] {
	return ids.filter((x) => !closure(all, [x]).includes(id));
}

/** The same release without the features that need the package manager: the page has no way for it to its servers. */
export function withoutLine(r: Release): Release {
	const some = (p: System, all = p.features ?? {}) => Object.fromEntries(Object.entries(all).filter(([id]) => {
		const needs = closure(all, [id]), covered = layeredIn(p, needs).features;
		return requiredLayers(p, needs).every((x) => covered.includes(x)) && needs.every((x) => covered.includes(x) || all[x]!.layer || !all[x]!.packages.length);
	}));
	return { ...r, systems: Object.fromEntries(Object.entries(r.systems).map(([id, p]) => [id, { ...p, features: some(p) }])) };
}

/** The parts of the release that a machine of this recipe has on the drive when setup ends. Setup starts Linux itself, so it needs no golden machine. */
export function partsFor(p: System, features: string[]): Digest[] {
	const f = features.map((id) => p.features?.[id]).filter((x) => !!x);
	return [...new Set([
		p.kernel, p.runtime, p.image, ...p.packs, ...(features.includes("desktop") && p.desktop ? [p.desktop.part] : []),
		...layeredIn(p, features).layers, ...f.flatMap((x) => [...(x.layer ? [x.layer] : []), ...x.packs]),
	])];
}

/** The bytes of a part that must be here before Linux starts for the first time. The machine gets the rest of its image by itself. */
export function early({ role, first, bytes, piece = bytes }: Named): number {
	const last = bytes - Math.floor((bytes - 1) / piece) * piece;
	return role === "image" && first ? Math.min(first + last, bytes) : bytes;
}

/** The memory in MiB that a machine with these programs gets when the user does not choose. */
export const memoryFor = (p: System, features: string[]): number =>
	Math.max(p.memoryMiB, features.includes("desktop") ? p.desktop?.memoryMiB ?? 0 : 0, ...features.map((id) => p.features?.[id]?.memoryMiB ?? 0));

/** The last part of the name of a machine: what it is good for. */
export function edition(all: Record<string, Feature>, features: string[]): string {
	return features.includes("desktop") ? "desktop" : features.some((id) => all[id]?.group === "code") ? "dev" : "terminal";
}
/** The name of a machine, for example bunix-debian-13.8-desktop. */
export const machineName = (r: Release, x: Pick<Recipe, "system" | "features">): string => {
	const p = r.systems[x.system]!;
	return ["bunix", x.system, ...(p.version ? [p.version] : []), edition(p.features ?? {}, x.features)].join("-").toLowerCase();
};

export interface Cost {
	/** Bytes that setup still gets from the site, and from the servers of the system. */
	parts: number;
	packages: number;
	/** Bytes on the drive at the end, and those that are not there yet: about, because nobody knows how well the files of a user pack. */
	space: number;
	needs: number;
	/** Those of the parts that must be here before the first start. */
	first: number;
	/** Seconds of work in Linux, on the PC that made the release. */
	work: number;
}

/** What a choice needs to be known for its cost. */
export type Chosen = Pick<Recipe, "system" | "features"> & { settings?: Pick<Recipe["settings"], "memoryMiB"> };

/** The first changes of a machine. */
const CHANGES = 100e6;
/** A saved machine has the memory in use, packed: 0.17 of all at the prompt (measured), more with programs. There are two, because a new one never goes over the old one. */
const SAVED = 0.3 * 2 * 2 ** 20;

/** Bytes of each part that are in this browser already. */
export type Here = ReadonlyMap<Digest, number>;

export function costOf(r: Release, x: Chosen, here: Here = new Map()): Cost {
	const p = r.systems[x.system]!, covered = layeredIn(p, x.features).features;
	const f = [...new Set(x.features)].filter((id) => !covered.includes(id)).map((id) => p.features?.[id]).filter((y) => !!y);
	const sum = (g: (y: Feature) => number) => f.reduce((n, y) => n + g(y), 0), bytes = (all: Digest[], f: (d: Digest) => number = () => 0) => all.reduce((n, d) => n + Math.max(0, part(r, d).bytes - f(d)), 0);
	const all = partsFor(p, x.features), parts = bytes(all, (d) => here.get(d) ?? 0), packages = sum((y) => (y.layer ? 0 : y.bytes));
	const memory = x.settings?.memoryMiB ?? memoryFor(p, x.features), own = sum((y) => (y.layer ? 0 : y.space)) + memory * SAVED + CHANGES;
	const first = all.map((d) => part(r, d)).reduce((n, y) => n + Math.max(0, early(y) - (here.get(y.digest) ?? 0)), 0);
	return { parts, packages, first, space: bytes(all) + own, needs: parts + packages + own, work: BASE_SECONDS - (x.features.length ? 0 : SECONDS.checking) + sum((y) => y.seconds) };
}

/** Bytes that the choice of one more feature adds. */
export function addedBytes(r: Release, x: Pick<Recipe, "system" | "features">, id: string, here?: Here): number {
	const all = r.systems[x.system]!.features ?? {}, base = x.features.filter((f) => f !== id), more = closure(all, [...base, id]);
	const n = (features: string[]) => { const c = costOf(r, { system: x.system, features }, here); return c.parts + c.packages; };
	return n(more) - n(without(all, base, id));
}

/**
 * Seconds that setup takes. `rate`: bytes a second of this line; `slow`: how
 * much slower this PC is than the one of the build. Null: nobody measured the
 * line, so nobody knows.
 */
export function seconds(c: Cost, rate: number | null, slow: number): number | null {
	return rate ? (c.first + c.packages) / rate + c.work * slow : null;
}
