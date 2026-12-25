// SPDX-License-Identifier: 0BSD
import type { Release } from "../src/release.ts";
import { costOf as baseCost, type Chosen, type Cost, type Here } from "../src/setup/catalog.ts";
import { choose } from "../src/setup/choices.ts";
import { setupGolden } from "./golden-choice.ts";
export * from "../src/setup/catalog.ts";

/** The first session reads the golden directly. The saved machine keeps its own memory and disk. */
export function costOf(r: Release, x: Chosen, here?: Here): Cost {
	const cost = baseCost(r, x, here), copy = setupGolden(r, x.system, x.features, x.settings);
	if (copy) {
		cost.first += copy.part.bytes;
		cost.parts += copy.part.bytes;
	}
	return cost;
}

export function addedBytes(r: Release, x: Pick<Chosen, "system" | "features">, id: string, here?: Here): number {
	const features = r.systems[x.system]!.features ?? {}, on = choose(features, x.features, id, true);
	const bytes = (ids: string[]) => {
		const c = costOf(r, { ...x, features: ids }, here);
		return c.parts + c.packages;
	};
	return Math.max(0, bytes(on) - bytes(choose(features, x.features, id, false)));
}
