// SPDX-License-Identifier: 0BSD
import { isDigest, type Digest, type System } from "../src/release.ts";

/** The kernel accepts 16 disks. The base and the writable disk use two. */
export const MAX_LAYERS = 14;

export interface Selection {
	features: string[];
	layers: Digest[];
	golden: Digest | null;
}

export interface LayerSystem extends System {
	selections?: Selection[];
	layers?: Digest[];
	layered?: string[];
}

export function validLayers(layers: unknown, image: Digest): layers is Digest[] {
	return Array.isArray(layers) && layers.length <= MAX_LAYERS && layers.every(isDigest)
		&& !layers.includes(image) && new Set(layers).size === layers.length;
}

export const sameList = (a: readonly string[], b: readonly string[]): boolean =>
	a.length === b.length && a.every((value, i) => value === b[i]);

/** Prefer the largest subset. Break ties in favor of features without packages. */
export function selectionFor(p: LayerSystem, features: readonly string[]): Selection | null {
	let best: Selection | null = null, bestRequired = 0;
	for (const s of p.selections ?? []) {
		if (!s.features.every((id) => features.includes(id))) continue;
		const required = s.features.filter((id) => p.features?.[id]?.packages.length === 0).length;
		if (!best || s.features.length > best.features.length || (s.features.length === best.features.length && required > bestRequired)) {
			best = s;
			bestRequired = required;
		}
	}
	return best;
}

export function layeredIn(p: LayerSystem, features: readonly string[]): Pick<Selection, "features" | "layers"> {
	if (p.layers) return { layers: p.layers, features: p.layered ?? [] };
	return selectionFor(p, features) ?? { layers: [], features: [] };
}
