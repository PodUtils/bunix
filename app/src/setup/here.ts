// SPDX-License-Identifier: 0BSD
// What a Linux that is there already has of the catalogue, what it can get,
// and what it can lose. Its layers never change (without.ts), so a feature
// with no packages and no switch stays as it is. Linux itself says what is
// there: the record can be older than the last "apt remove" of the user, and
// release three wrote programs into it that were never installed.

import type { Content } from "../content.ts";
import { releaseFor, type Fit } from "../releases.ts";
import type { Feature, Release, System } from "../release.ts";
import { newer } from "./bring.ts";
import { bundled, closure } from "./choices.ts";

export interface Here {
	/** The release that supplied the package trials and their files. */
	packageRelease: Release | null;
	/** What the page shows, each with its packages. */
	all: Record<string, Feature>;
	/** Those that are in this Linux. */
	has: string[];
	/** Those of `has` that nothing can take away. */
	stays: string[];
	/** What this Linux cannot get, because it needs a layer. */
	never: string[];
	/** The desktop package of the release, for a Linux that has a desktop. `newer`: it is newer than the one there. */
	desktop: { feature: Feature; newer: boolean } | null;
}

/** Can a Linux that runs get it, and lose it again? */
export const changes = (f: Pick<Feature, "packages" | "on">): boolean => f.packages.length > 0 || !!f.on;

interface PublishedPrograms {
	system: string;
	content: Content;
}

/** Find the trials for this base image. Package installation does not change the layers. */
async function triedFor(image: string, newest: Release | null, published?: PublishedPrograms): Promise<Fit | null> {
	if (!newest) return null;
	if (!published) {
		const matches = Object.keys(newest.systems).filter((id) => newest.systems[id]!.image === image);
		return matches.length === 1 ? { system: matches[0]!, release: newest } : null;
	}
	const { system, content } = published;
	const current = newest.systems[system];
	if (current?.image === image) return { system, release: newest };
	const fit = await releaseFor({ image, system }, newest, content).catch(() => null);
	return fit?.system === system ? fit : null;
}

/** `present`: which of these packages are in Linux. Null: Linux does not say it, and the record counts. */
export async function look(system: System, record: string[], newest: Release | null, present: (names: string[]) => Promise<string[] | null>, published?: PublishedPrograms, desktopThere?: () => Promise<string | null>): Promise<Here> {
	// A machine of release three does not know the packages of its layers. A release with the same image has tried them.
	const fit = await triedFor(system.image, newest, published);
	const tried = fit?.release.systems[fit.system]?.features ?? {};
	const saved = system.features ?? {};
	const layered = (id: string) => !!system.layered?.includes(id) || !!saved[id]?.onBase;
	const known = Object.fromEntries(Object.entries(saved).map(([id, f]): [string, Feature] => {
		// Selecting the layer supplies the files without installing the desktop package.
		if (id === "desktop" && layered(id)) {
			if (!changes(f)) return [id, f];
			if (f.own) {
				const { own: _, ...layer } = f;
				return [id, { ...layer, packages: [] }];
			}
		}
		const trial = tried[id];
		return [id, !changes(f) && trial && changes(trial) ? trial : f];
	}));
	// A newer desktop brings switches that the release of this Linux does not know, such as the screen reader.
	const pack = tried.desktop?.own ? tried.desktop : null, desktopHas = pack ? await desktopThere?.() || "" : "";
	if (desktopHas && desktopHas !== "0") for (const [id, f] of Object.entries(tried)) if (!known[id] && f.needs.includes("desktop") && changes(f) && f.needs.every((n) => known[n])) known[id] = f;
	const ids = Object.keys(known);
	const maybe = ids.filter((id) => record.includes(id) || layered(id)), names = [...new Set(maybe.flatMap((id) => known[id]!.packages))];
	const said = names.length ? await present(names) : [], there = new Set(said);
	const is = (id: string): boolean => {
		const f = known[id];
		if (!f) return false;
		if (f.packages.length && said) return f.packages.every((p) => there.has(p));
		// A switch of something that is not there is not on.
		return changes(f) ? record.includes(id) && f.needs.every(is) : layered(id);
	};
	const mine = maybe.filter(is), can = (id: string) => mine.includes(id) || closure(known, [id]).every((x) => mine.includes(x) || changes(known[x]!));
	// What is there without what it needs can only go. Else its tick would ask for the rest.
	const all = Object.fromEntries(ids.filter(can).map((id) => [id, { ...known[id]!, needs: known[id]!.needs.filter((n) => mine.includes(n) || can(n)) }]));
	const has = bundled(all, mine);
	const desktop = pack && mine.includes("desktop") ? { feature: pack, newer: newer(pack.own!.version, desktopHas) } : null;
	return { desktop, packageRelease: fit?.release ?? null, all, has, stays: has.filter((id) => !changes(all[id]!)), never: ids.filter((id) => !can(id)) };
}
