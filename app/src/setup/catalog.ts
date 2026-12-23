// SPDX-License-Identifier: 0BSD
// What setup offers, and what a choice costs. All of it comes from the
// release: a feature is there only when the build has installed, started and
// checked it with its system.

import { part, type Digest, type Feature, type FeatureGroup, type Release, type System } from "../release.ts";
import { BASE_SECONDS } from "./estimate.ts";
import type { Recipe } from "./recipe.ts";

export const GROUPS: FeatureGroup[] = ["daily", "code", "server"];

/** The chosen features and all that they need, each after what it needs. */
export function closure(all: Record<string, Feature>, ids: string[]): string[] {
	const out: string[] = [], add = (id: string, way: string[]) => {
		if (out.includes(id) || way.includes(id) || !all[id]) return;
		for (const n of all[id].needs) add(n, [...way, id]);
		out.push(id);
	};
	for (const id of ids) add(id, []);
	return out;
}

/** The features that stay when `id` goes: without those that need it. */
export function without(all: Record<string, Feature>, ids: string[], id: string): string[] {
	return ids.filter((x) => !closure(all, [x]).includes(id));
}

/** The parts of the release that a machine of this recipe has on the drive when setup ends. Setup starts Linux itself, so it needs no golden machine. */
export function partsFor(p: System, features: string[]): Digest[] {
	const f = features.map((id) => p.features?.[id]).filter((x) => !!x);
	return [...new Set([
		p.kernel, p.runtime, p.image, ...p.packs, ...(features.includes("desktop") && p.desktop ? [p.desktop.part] : []),
		...f.flatMap((x) => [...(x.layer ? [x.layer] : []), ...x.packs]),
	])];
}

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
	/** Bytes that setup gets from the site, and from the servers of the system. */
	parts: number;
	packages: number;
	/** Bytes on the drive at the end. */
	space: number;
	/** Seconds of work in Linux, on the PC that made the release. */
	work: number;
}

/** A saved machine, and room for the first changes. */
const ROOM = 300e6;

export function costOf(r: Release, x: Pick<Recipe, "system" | "features">): Cost {
	const p = r.systems[x.system]!, f = x.features.map((id) => p.features?.[id]).filter((y) => !!y);
	const sum = (g: (y: Feature) => number) => f.reduce((n, y) => n + g(y), 0), parts = partsFor(p, x.features).reduce((n, d) => n + part(r, d).bytes, 0);
	return { parts, packages: sum((y) => (y.layer ? 0 : y.bytes)), space: parts + sum((y) => (y.layer ? 0 : y.space)) + ROOM, work: BASE_SECONDS + sum((y) => y.seconds) };
}

/** Bytes that the choice of one more feature adds. */
export function addedBytes(r: Release, x: Pick<Recipe, "system" | "features">, id: string): number {
	const all = r.systems[x.system]!.features ?? {}, base = x.features.filter((f) => f !== id), more = closure(all, [...base, id]);
	const n = (features: string[]) => { const c = costOf(r, { system: x.system, features }); return c.parts + c.packages; };
	return n(more) - n(without(all, base, id));
}

/**
 * Seconds that setup takes. `rate`: bytes a second of this line; `slow`: how
 * much slower this PC is than the one of the build. Null: nobody measured the
 * line, so nobody knows.
 */
export function seconds(c: Cost, rate: number | null, slow: number): number | null {
	return rate ? (c.parts + c.packages) / rate + c.work * slow : null;
}
