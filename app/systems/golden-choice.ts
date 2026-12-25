// SPDX-License-Identifier: 0BSD
import type { Release } from "../src/release.ts";
import { selectionFor } from "./layers.ts";
import { memoryFor } from "../src/setup/catalog.ts";

// Keep the optional field in the selection build. Shared source text affects the minified plain worker.
declare module "../src/release.ts" {
	interface Part {
		/** RAM size of a golden with layers. */
		memoryMiB?: number;
	}
}

type Sizes = { memoryMiB?: number | null; diskGiB?: number | null };

/** Only a new disk of the tested size can take this copy. */
export function setupGolden(r: Release, system: string, features: string[], sizes?: Sizes) {
	const p = r.systems[system]!, selected = p.layers?.length ? p : selectionFor(p, features);
	if (!selected?.golden || (sizes?.diskGiB ?? p.diskGiB) !== p.diskGiB) return null;
	const part = r.parts[selected.golden]!;
	const memory = sizes?.memoryMiB ?? memoryFor(p, features);
	return part.role === "golden" && part.memoryMiB === memory ? { part, memory } : null;
}

/** The session compares its requested RAM with the size of the tested copy. Keep the stored release intact. */
export function forGolden(r: Release, system: string, memoryMiB: number): Release {
	const p = r.systems[system]!;
	return p.memoryMiB === memoryMiB ? r : { ...r, systems: { ...r.systems, [system]: { ...p, memoryMiB } } };
}
