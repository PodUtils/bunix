// SPDX-License-Identifier: 0BSD
// Which layers a machine gets. A layer is a disk with programs that the build
// has installed; the guest puts it between the image and the changes.

import { isDigest, partsOf, type Digest, type Release, type Selection, type System } from "../src/release.ts";

/** The kernel accepts 16 disks. The base and the writable disk use two. */
export const MAX_LAYERS = 14;

export function validLayers(layers: unknown, image: Digest): layers is Digest[] {
	return Array.isArray(layers) && layers.length <= MAX_LAYERS && layers.every(isDigest)
		&& !layers.includes(image) && new Set(layers).size === layers.length;
}

export const sameList = (a: readonly string[], b: readonly string[]): boolean =>
	a.length === b.length && a.every((value, i) => value === b[i]);

/** These choices require a layer because the build has no tested package installation. */
export function requiredLayers(p: System, features: readonly string[]): string[] {
	return features.filter((id) => p.features?.[id]?.packages.length === 0 && !p.features[id]!.onBase && p.selections?.some((s) => s.features.includes(id)));
}

/** The largest subset that includes every feature that needs a layer. */
export function selectionFor(p: System, features: readonly string[]): Selection | null {
	const required = requiredLayers(p, features);
	let best: Selection | null = null;
	for (const s of p.selections ?? []) {
		if (s.features.every((id) => features.includes(id)) && required.every((id) => s.features.includes(id))
			&& (!best || s.features.length > best.features.length)) best = s;
	}
	return best;
}

export function layeredIn(p: System, features: readonly string[]): Pick<Selection, "features" | "layers"> {
	if (p.layers) return { layers: p.layers, features: p.layered ?? [] };
	return selectionFor(p, features) ?? { layers: [], features: [] };
}

/** Whether a machine with these features can show a desktop. Without one it needs no screen, and nothing of it is loaded. */
export const screenFor = (p: System, features: readonly string[]): System["desktop"] =>
	features.includes("desktop") || !p.features?.desktop?.own && !requiredLayers(p, ["desktop"]).length ? p.desktop : null;

/** Keep only the parts that the selected machine can use. `features`: all of the machine, also those that are no layer. */
export function withSelection(r: Release, system: string, s: Selection | null, features: readonly string[] = s?.features ?? []): Release {
	const source: System = r.systems[system]!;
	if (s && !source.selections?.includes(s)) throw Object.assign(new Error("the system has no such selection"), { code: "content-missing" });
	const { selections: _, ...all } = source, plain = screenFor(source, features) || !all.desktop ? all : { ...all, desktop: null };
	if (!source.selections?.length && plain === all) return r;
	const chosen: System = s ? { ...plain, layers: s.layers, layered: s.features, golden: s.golden } : plain;
	const keep = new Set(partsOf(chosen));
	return { ...r, system, systems: { [system]: chosen }, parts: Object.fromEntries([...keep].map((d) => [d, r.parts[d]!])) };
}

/** A snapshot depends on the base and every read-only disk in device order. */
export const abiOf = (p: Pick<System, "restoreAbi" | "image" | "layers">): string =>
	p.layers?.length ? [p.restoreAbi, p.image, ...p.layers].join("+") : p.restoreAbi;
