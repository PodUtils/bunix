// SPDX-License-Identifier: 0BSD
import { isDigest, partsOf, type Release, type Digest, type Feature, type System } from "../src/release.ts";

/** The kernel accepts 16 disks. The base and the writable disk use two. */
export const MAX_LAYERS = 14;

export interface Selection {
	features: string[];
	layers: Digest[];
	golden: Digest | null;
}

export interface LayerSystem extends System {
	selections?: Selection[];
	features?: Record<string, Feature & { onBase?: true }>;
	layers?: Digest[];
	layered?: string[];
}

export function validLayers(layers: unknown, image: Digest): layers is Digest[] {
	return Array.isArray(layers) && layers.length <= MAX_LAYERS && layers.every(isDigest)
		&& !layers.includes(image) && new Set(layers).size === layers.length;
}

export const sameList = (a: readonly string[], b: readonly string[]): boolean =>
	a.length === b.length && a.every((value, i) => value === b[i]);

/** These choices require a layer because the build has no tested package installation. */
export function requiredLayers(p: LayerSystem, features: readonly string[]): string[] {
	return features.filter((id) => p.features?.[id]?.packages.length === 0 && !p.features[id]!.onBase && p.selections?.some((s) => s.features.includes(id)));
}

/** The largest subset that includes every feature that needs a layer. */
export function selectionFor(p: LayerSystem, features: readonly string[]): Selection | null {
	const required = requiredLayers(p, features);
	let best: Selection | null = null;
	for (const s of p.selections ?? []) {
		if (s.features.every((id) => features.includes(id)) && required.every((id) => s.features.includes(id))
			&& (!best || s.features.length > best.features.length)) best = s;
	}
	return best;
}

export function layeredIn(p: LayerSystem, features: readonly string[]): Pick<Selection, "features" | "layers"> {
	if (p.layers) return { layers: p.layers, features: p.layered ?? [] };
	return selectionFor(p, features) ?? { layers: [], features: [] };
}

/** Keep only the parts that the selected machine can use. */
export function withSelection(r: Release, system: string, s: Selection | null): Release {
	const source: LayerSystem = r.systems[system]!;
	if (s && !source.selections?.includes(s)) throw Object.assign(new Error("the system has no such selection"), { code: "content-missing" });
	if (!source.selections?.length && !s) return r;
	const { selections: _, ...plain } = source;
	const chosen: LayerSystem = s ? { ...plain, layers: s.layers, layered: s.features, golden: s.golden } : plain;
	const keep = new Set([...partsOf(chosen), ...chosen.layers ?? []]);
	return { ...r, system, systems: { [system]: chosen }, parts: Object.fromEntries([...keep].map((d) => [d, r.parts[d]!])) };
}

/** A snapshot depends on the base and every read-only disk in device order. */
export const abiOf = (p: Pick<LayerSystem, "restoreAbi" | "image" | "layers">): string =>
	p.layers?.length ? [p.restoreAbi, p.image, ...p.layers].join("+") : p.restoreAbi;
