// SPDX-License-Identifier: 0BSD
// The draft of a cloth, as a weaver writes it: which threads there are, and
// for each crossing of a warp thread (end) and a weft thread (pick), which of
// the two lies on top. A machine has one cloth. It follows from the machine
// alone (system, features, name), so the page, the icon and the desktop all
// show the same one. No DOM, no time and no chance here.

/** The colour in the light and in the dark photograph. */
export const DYES = {
	petrol: ["#253f43", "#30494b"], walnut: ["#605143", "#705e4d"], indigo: ["#596b81", "#687a8e"], teal: ["#487f80", "#568c89"],
	brick: ["#b88066", "#c18c70"], moss: ["#9ca786", "#a6ae90"], weld: ["#d1b56e", "#d6bd81"], rose: ["#e1c5ba", "#e0c9be"],
	madder: ["#914746", "#a35953"], sand: ["#c0ab88", "#baa78a"], linen: ["#dfd4bb", "#d6cbb2"], chalk: ["#f1eddf", "#e6e1d2"],
} as const;
export type Dye = keyof typeof DYES;
export type PartId = "kernel" | "base" | "desktop" | "programs" | "settings";

/** One pick: the thread that goes across, and its weave. */
export interface Row {
	part: PartId;
	weave: string;
	dye: Dye;
	feature?: string;
}
export interface Cloth {
	system: string;
	name: string;
	ends: number;
	picks: number;
	warp: Dye[];
	/** Row 0 is woven first. */
	rows: Row[];
	parts: { id: PartId; from: number; picks: number }[];
}
export interface ClothOf {
	system?: string;
	desktop?: boolean;
	features?: readonly string[];
	/** The name that the user gave. The hem carries it. */
	name?: string;
}

const mod = (n: number, d: number) => ((n % d) + d) % d;
const point = (n: number, width: number) => Math.abs(mod(n, width) - width / 2);
const draft = (ends: number, picks: number, lift: (e: number, p: number) => boolean): string[] =>
	Array.from({ length: picks }, (_, p) => Array.from({ length: ends }, (_, e) => (lift(e, p) ? "x" : ".")).join(""));

/** "x": the warp thread is on top. No thread floats over more than seven others. */
const WEAVES: Record<string, string[]> = {
	plain: ["x.", ".x"],
	basket: ["xx..", "xx..", "..xx", "..xx"],
	twill: draft(4, 4, (e, p) => mod(e - p, 4) < 2),
	satin: draft(5, 5, (e, p) => mod(e - 2 * p, 5) === 0),
	// The threading turns every 21 ends, and the face of the twill changes on a slower diagonal.
	herringbone: draft(42, 24, (e, p) => {
		const step = point(e, 42) - p;
		return mod(step, 4) < (mod(step, 24) < 13 ? 3 : 1);
	}),
	waffle: draft(6, 6, (e, p) => {
		const bind = mod(e - p, 6);
		return bind === 0 || bind !== 3 && point(e, 6) < point(p, 6);
	}),
	rib: ["xxx...", "...xxx"],
	cord: ["x.", "x.", ".x", ".x"],
	reverse: draft(4, 4, (e, p) => (e + p) % 4 < 2),
	seed: draft(4, 4, (e, p) => mod(e - [0, 2, 1, 3][p]!, 4) === 0),
};

/** Each feature has a dye, and a small weave that tells it apart without the colour. */
export const FEATURES: Record<string, { dye: Dye; weave: string }> = {
	browser: { dye: "indigo", weave: "reverse" }, office: { dye: "weld", weave: "basket" }, media: { dye: "rose", weave: "rib" }, python: { dye: "moss", weave: "waffle" },
	node: { dye: "teal", weave: "cord" }, code: { dye: "walnut", weave: "seed" }, containers: { dye: "petrol", weave: "twill" }, ssh: { dye: "brick", weave: "satin" },
};
/** A feature that this table does not know yet. */
const OTHER = { dye: "sand", weave: "twill" } as const;

/**
 * The hem is a border of tiles, each of four figured ends and two plain ones.
 * A tile is a letter of the name, eight picks for its eight bits, the highest
 * first. In the figure, phase 0 always rises and phase 3 always sinks; phase
 * 1 and 2 rise where the bit is 1. After the name the tiles go back in a
 * mirror, so the border fills the width.
 */
export function over(weave: string, end: number, pick: number): boolean {
	if (weave.startsWith(":")) {
		const col = end % 6;
		return col >= 4 ? (end + pick) % 2 === 0 : (col + pick) % 4 < (weave[1 + Math.floor(end / 6)] === "1" ? 3 : 1);
	}
	const m = WEAVES[weave]!, row = m[pick % m.length]!;
	return row[end % row.length] === "x";
}

interface Plan {
	weave: string;
	body: Dye;
	desk: Dye;
	seam: Dye;
	/** The warp from the left. */
	stripes: [Dye, number][];
	/** One thread out of the row. Its place depends on the name. */
	thread: Dye;
	inset: number;
}
const SYSTEMS: Record<string, Plan> = {
	debian: {
		weave: "plain", body: "teal", desk: "linen", seam: "sand", thread: "sand", inset: 47,
		stripes: [["petrol", 2], ["linen", 2], ["teal", 22], ["linen", 12], ["sand", 3], ["teal", 26], ["petrol", 2], ["linen", 12], ["teal", 3]],
	},
	ubuntu: {
		weave: "twill", body: "sand", desk: "chalk", seam: "walnut", thread: "linen", inset: 19,
		stripes: [["petrol", 2], ["sand", 6], ["weld", 32], ["walnut", 2], ["weld", 5], ["linen", 17], ["weld", 8], ["walnut", 2], ["sand", 10]],
	},
	arch: {
		weave: "herringbone", body: "linen", desk: "chalk", seam: "madder", thread: "brick", inset: 29,
		stripes: [["petrol", 2], ["madder", 47], ["brick", 9], ["madder", 14], ["sand", 2], ["madder", 8], ["walnut", 2]],
	},
	alpine: {
		weave: "waffle", body: "linen", desk: "chalk", seam: "indigo", thread: "linen", inset: 15,
		stripes: [["petrol", 1], ["indigo", 2], ["chalk", 30], ["linen", 7], ["chalk", 7], ["indigo", 2], ["chalk", 2], ["indigo", 1]],
	},
};
/** Threads across the widest cloth. */
export const ENDS = 84;

function hash(s: string): number {
	let n = 2166136261;
	for (const c of s) n = Math.imul(n ^ c.codePointAt(0)!, 16777619);
	return n >>> 0;
}

/** The rows of the border with the name: one tier, or two for a long name. */
function hem(name: string, tiles: number): string[] {
	const bytes = [...new TextEncoder().encode(name)].slice(0, tiles * 2), out: string[] = [];
	for (let t = 0; t * tiles < bytes.length; t++) {
		const tier = bytes.slice(t * tiles, (t + 1) * tiles);
		for (let bit = 7; bit >= 0; bit--) out.push(`:${Array.from({ length: tiles }, (_, i) => {
			const at = i % (2 * tier.length);
			return (tier[Math.min(at, 2 * tier.length - 1 - at)]! >> bit) & 1;
		}).join("")}`);
		out.push("plain", "plain");
	}
	return out;
}

/** The cloth of a machine. */
export function clothOf({ system = "debian", desktop = true, features = [], name = "" }: ClothOf = {}): Cloth {
	const known = Object.hasOwn(SYSTEMS, system) ? system : "debian", s = SYSTEMS[known]!, title = name.trim() || system, rows: Row[] = [];
	const warp = s.stripes.flatMap(([dye, n]) => Array<Dye>(n).fill(dye));
	warp[s.inset + hash(title) % 9] = s.thread;
	const add = (part: PartId, n: number, weave: string, dye: Dye, feature?: string) => {
		for (let i = 0; i < n; i++) rows.push(feature ? { part, weave, dye, feature } : { part, weave, dye });
	};
	add("kernel", 5, "plain", "petrol");
	add("kernel", 1, "plain", s.seam);
	add("kernel", 2, "plain", "petrol");
	add("base", 56, s.weave, s.body);
	if (desktop) {
		add("desktop", 2, "plain", s.seam);
		add("desktop", 20, s.weave, s.desk);
	}
	for (const f of new Set(features)) {
		if (f === "desktop") continue;
		const { dye, weave } = Object.hasOwn(FEATURES, f) ? FEATURES[f]! : OTHER;
		add("programs", 1, "plain", "linen", f);
		add("programs", 6, weave, dye, f);
	}
	add("settings", 2, "plain", "sand");
	for (const w of hem(title, Math.ceil(warp.length / 6))) add("settings", 1, w, w === "plain" ? "linen" : "petrol");
	add("settings", 1, "plain", s.seam);
	add("settings", 3, "plain", "petrol");
	const parts = (["kernel", "base", "desktop", "programs", "settings"] as const).map((id) => ({ id, from: rows.findIndex((r) => r.part === id), picks: rows.filter((r) => r.part === id).length }));
	return { system: known, name: title, ends: warp.length, picks: rows.length, warp, rows, parts };
}

/** The smallest honest picture of a cloth: 8 x 8 of its crossings, with its main stripes and its first two features. */
export function iconOf({ ends, warp, rows, parts }: Cloth): { dye: Dye; up: boolean }[] {
	const at = Array.from({ length: 8 }, (_, x) => { const c = Math.floor((x + .5) * ends / 8); return x ? c - c % 4 + x % 4 : 0; });
	const from = (id: PartId) => parts.find((p) => p.id === id)!, desk = from("desktop"), base = from("base").from, picks = [base, base + 1, base + 2, base + 3];
	if (desk.picks) picks.push(desk.from + 2, desk.from + 3);
	for (const f of [...new Set(rows.map((r) => r.feature).filter((x) => !!x))].slice(0, 2)) picks.push(rows.findIndex((r) => r.feature === f) + 2);
	while (picks.length < 8) picks.push(from("settings").from + 2 + picks.length);
	return picks.flatMap((p) => at.map((e) => { const up = over(rows[p]!.weave, e, p); return { dye: up ? warp[e]! : rows[p]!.dye, up }; }));
}
