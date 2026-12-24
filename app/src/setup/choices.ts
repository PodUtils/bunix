// SPDX-License-Identifier: 0BSD
// The catalogue (features/catalog.json): everything that a person can choose
// for a Linux, with its words. How a system does it is in the features.json of
// that system, and a choice is offered only when the release has it: the build
// has tried it there, switched on and taken away again.
//
// All choices are ids in one list, Recipe.features. A bundle stands for single
// things: when all of them are chosen, the list has the bundle.

import data from "../../../features/catalog.json" with { type: "json" };

export interface Entry {
	group: string;
	title: string;
	line: string;
	/** For a sentence: "Debian with ...". Not there: the title. */
	short?: string;
	/** Other words that find it. */
	words?: string;
	needs?: string[];
	/** It cannot go with these. */
	not?: string[];
	/** Only the page with everything shows it. */
	more?: true;
	/** A bundle of these single things. */
	of?: string[];
	/** One of several. "" is what Linux has by itself; the others are ids. */
	one?: Record<string, string>;
	/** A setting: the id of its field on the page "Settings". */
	at?: string;
	/** A part of the recommended setup. */
	usual?: true;
}
export interface Catalog {
	format: 1;
	/** The groups with their titles, in the order of the page. */
	groups: Record<string, string>;
	/** Other ways to a Linux than the programs below. False: this release does not show it, and loads nothing for it. */
	ways: Record<"own-linux", boolean>;
	entries: Record<string, Entry>;
}

export const CATALOG = data as Catalog;
const { entries } = CATALOG;
export const entry = (id: string): Entry | null => (Object.hasOwn(entries, id) ? entries[id]! : null);

/** What is known of a feature here: the release has it with its needs. */
export type Offered = Record<string, { needs: string[] }>;

/** The chosen things and all that they need, each after what it needs. */
export function closure(all: Offered, ids: string[]): string[] {
	const out: string[] = [], add = (id: string, way: string[]) => {
		if (out.includes(id) || way.includes(id) || !Object.hasOwn(all, id)) return;
		for (const n of all[id]!.needs) add(n, [...way, id]);
		out.push(id);
	};
	for (const id of ids) add(id, []);
	return out;
}

/** What stays when `id` goes: without those that need it. */
export function without(all: Offered, ids: string[], id: string): string[] {
	return ids.filter((x) => !closure(all, [x]).includes(id));
}

/** The single things of a bundle, if this system has them all. */
const inside = (all: Offered, id: string): string[] | null => {
	const of = entry(id)?.of;
	return of?.every((x) => Object.hasOwn(all, x)) ? of : null;
};

/** Each bundle as its single things. */
export const singles = (all: Offered, ids: string[]): string[] => [...new Set(ids.flatMap((id) => inside(all, id) ?? [id]))];

/** The shortest list that says the same: a bundle in place of all its single things. */
export function bundled(all: Offered, ids: string[]): string[] {
	let out = [...new Set(ids)];
	for (const id of Object.keys(all)) {
		const of = inside(all, id);
		if (!of) continue;
		if (of.every((x) => out.includes(x))) out.splice(out.findIndex((x) => of.includes(x)), 0, id);
		if (out.includes(id)) out = out.filter((x) => !of.includes(x));
	}
	return closure(all, [...new Set(out)]);
}

/** What `id` cannot stand beside. */
export function rivals(id: string): string[] {
	const others = Object.values(entries).filter((e) => e.one && Object.hasOwn(e.one, id)).flatMap((e) => Object.keys(e.one!));
	const said = Object.entries(entries).filter(([, e]) => e.not?.includes(id)).map(([x]) => x);
	return [...new Set([...entry(id)?.not ?? [], ...said, ...others])].filter((x) => x && x !== id);
}

/** The list after the user has ticked `id`, or has taken the tick away. What it needs comes with it; what cannot stand beside it goes. */
export function choose(all: Offered, ids: string[], id: string, on: boolean): string[] {
	const mine = inside(all, id) ?? [id];
	let now = singles(all, ids);
	if (!on) for (const x of mine) now = without(all, now, x);
	else {
		for (const x of closure(all, mine)) for (const r of rivals(x)) now = without(all, now, r);
		now = closure(all, [...now, ...mine]);
	}
	return bundled(all, now);
}

/** The feature that is this one package and no other. Its box says then what is there, also later. */
export const featureOf = (all: Record<string, { packages: string[] }>, name: string): string | null =>
	Object.keys(all).find((id) => all[id]!.packages.length === 1 && all[id]!.packages[0] === name) ?? null;

/** Two things of a list that cannot stand beside each other. */
export function conflict(ids: string[]): [string, string] | null {
	for (const id of ids) {
		const other = rivals(id).find((r) => ids.includes(r));
		if (other) return [id, other];
	}
	return null;
}

export interface Row {
	id: string;
	/** For one of several: those that this system has. */
	one?: Record<string, string>;
}

/** The rows of the page, group by group. `everything`: each single thing; otherwise the bundles and the usual things. `settings`: can the user change this one here? */
export function rowsOf(all: Offered, everything: boolean, settings: (id: string) => boolean = () => false): { group: string; rows: Row[] }[] {
	const has = (id: string) => Object.hasOwn(all, id), hidden = new Set<string>();
	for (const [id, e] of Object.entries(entries)) {
		for (const x of Object.keys(e.one ?? {})) hidden.add(x);
		if (!e.of) continue;
		const whole = inside(all, id);
		if (whole && everything) hidden.add(id);
		else if (has(id)) for (const x of e.of) hidden.add(x);
	}
	// A feature without an entry shows its id, so nothing is left out in silence.
	const ids = [...Object.keys(entries), ...Object.keys(all).filter((id) => !entry(id))].filter((id) => !hidden.has(id) && (everything || !entry(id)?.more));
	const row = (id: string): Row[] => {
		const one = Object.entries(entry(id)?.one ?? {}).filter(([x]) => !x || has(x));
		if (entry(id)?.at) return settings(id) ? [{ id }] : [];
		return one.length > 1 ? [{ id, one: Object.fromEntries(one) }] : has(id) ? [{ id }] : [];
	};
	return Object.keys(CATALOG.groups).map((group, i) => ({ group, rows: ids.filter((id) => (entry(id)?.group ?? null) === group || (!i && !entry(id))).flatMap(row) })).filter((g) => g.rows.length);
}

/** What the catalogue has and this system does not. */
export const notHere = (all: Offered): string[] => Object.entries(entries).filter(([id, e]) => !e.of && !e.at && !Object.hasOwn(all, id) && !(e.one && Object.keys(e.one).some((x) => x && Object.hasOwn(all, x)))
	&& !Object.entries(entries).some(([b, o]) => o.of?.includes(id) && Object.hasOwn(all, b)) && !Object.values(entries).some((o) => o.one && Object.hasOwn(o.one, id))).map(([id]) => id);

const plain = (s: string): string => s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "");

/** Does the search find it? Each word must be somewhere in its words. */
export function finds(id: string, search: string, packages: string[] = []): boolean {
	const e = entry(id), text = plain([id, e?.title, e?.line, e?.words, ...Object.values(e?.one ?? {}), ...packages].join(" "));
	return plain(search).split(/\s+/).every((w) => text.includes(w));
}
