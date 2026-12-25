// SPDX-License-Identifier: 0BSD
// Reads the system packages of a build (systems/README.md). SYSTEMS is a list
// of directories with ":" between them (Windows: ";"); the first one is what a new user gets.

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { isDigest, isFileName } from "./src/release.ts";
import { validLayers } from "./systems/layers.ts";
import type { Ability, DiskRole, Feature, GuestAgent, Selection, System } from "./src/release.ts";
import { entry } from "./src/setup/choices.ts";

/** The description that the image build writes (podos-machine-1). */
interface Description {
	schema: "podos-machine-1";
	engine: string;
	arch: string;
	root: { size: number; sha256: string; id: string };
	disks: Record<string, { label: string }>;
	cmdline: string;
	folders?: System["folders"];
	agent: GuestAgent;
}

/** features.json of a system says how it does a feature, and features/catalog.json what it is for a person. Its sizes and its time come from the build. */
export type FeatureSource = Omit<Feature, "layer" | "packs" | "bytes" | "space" | "seconds"> & { parts?: string[] };
/** In features.json `own` names a file beside the layers of the system. Its hash takes that place, so a trial counts for these very bytes only. */
type FeatureJson = Omit<FeatureSource, "group" | "needs" | "own"> & { own?: { file: string; brings: string[] } };
/** What make-features.ts found, for one image: tried.json beside features.json. With another image nothing in it counts. */
export interface FeatureResults {
	image: string;
	/** `of`: the hash of the source of the feature (sourceHash). With another package or another check the trial says nothing. */
	selections?: Record<string, string>;
	features: Record<string, Pick<Feature, "bytes" | "space" | "seconds"> & { of: string }>;
}
export const sourceHash = (f: FeatureSource): string => createHash("sha256").update(JSON.stringify(f)).digest("hex");

export interface Package {
	id: string;
	/** Packages of ours: the files by their hash. */
	files: Map<string, string>;
	image: string;
	kernel: string;
	/** The SHA-256 and the size that the description names. */
	root: Description["root"];
	/** What setup can offer with it, before the build has tried it (make-features.ts). */
	features: Record<string, FeatureSource>;
	/** The file with the results of the trials, and what is in it. Null: there is none. */
	triedFile: string;
	tried: FeatureResults | null;
	/** Scripts that only the build of the golden machine uses. */
	build: { after?: string; copy?: string; cached?: string; warm?: string };
	system: Pick<System, "title" | "version" | "english" | "family" | "guest" | "disks" | "abilities" | "cpus" | "memoryMiB" | "diskGiB" | "cmdline" | "agent" | "folders">;
}

/** Each feature needs its words. */
function withCatalog(dir: string, how: Record<string, Omit<FeatureSource, "group" | "needs">>): Package["features"] {
	return Object.fromEntries(Object.entries(how).map(([id, f]) => {
		const e = entry(id);
		if (!e) throw new Error(`${dir}/features.json: features/catalog.json has no "${id}"`);
		return [id, { group: e.group, needs: e.needs ?? [], ...(e.usual ? { recommended: true } : {}), ...f }];
	}));
}

/** The page attaches these disks, in this order. */
const DISKS: DiskRole[] = ["base", "changes"], GUESTS: Record<string, System["guest"]> = { arm64: { cpu: "aarch64", page: 4096 }, amd64: { cpu: "x86_64", page: 4096 } };

function kernelCan(kernel: string): Ability[] {
	const about = join(dirname(kernel), "unkernel-artifact.json");
	if (!existsSync(about)) return [];
	const { abilities = [] } = JSON.parse(readFileSync(about, "utf8")) as { abilities?: string[] };
	return abilities.includes("close-errors") ? ["close-errors"] : [];
}

export function packages(): Package[] {
	const dirs = (process.env.SYSTEMS ?? join(import.meta.dirname, "systems/debian")).split(delimiter).filter(Boolean);
	return dirs.map((dir) => {
		const { format, id, image, kernel, ...own } = JSON.parse(readFileSync(join(dir, "system.json"), "utf8")) as Omit<Package["system"], "guest" | "disks" | "cmdline" | "agent" | "folders"> & { format: number; id: string; image?: string; kernel?: string };
		if (format !== 1 || !/^[a-z][a-z0-9-]*$/.test(id)) throw new Error(`${dir}: bad system.json`);
		const script = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : undefined);
		const big = id.toUpperCase().replaceAll("-", "_"), at = (p: string | undefined) => p && (isAbsolute(p) ? p : join(dir, p));
		const imageFile = process.env[`IMAGE_${big}`] ?? at(image) ?? process.env.IMAGE, kernelFile = process.env[`KERNEL_${big}`] ?? at(kernel) ?? process.env.UNKERNEL_WASM;
		if (!imageFile || !kernelFile) throw new Error(`${id}: set IMAGE_${big} (or IMAGE) and UNKERNEL_WASM`);
		const about = imageFile.replace(/\.[^.]+$/, ".json"), d = JSON.parse(readFileSync(about, "utf8")) as Description, guest = GUESTS[d.arch];
		if (d.schema !== "podos-machine-1" || d.engine !== "unkernel" || !guest || !d.agent?.path) throw new Error(`${about}: not a description that this build knows`);
		for (const op of ["ready", "serve", "stop"]) if (!(op in d.agent.limits)) throw new Error(`${about}: the guest program has no operation ${op}`);
		for (const r of DISKS) if (!d.disks[r]) throw new Error(`${about}: the image has no disk ${r}`);
		const files = new Map<string, string>();
		return {
			id, image: imageFile, kernel: kernelFile, root: d.root, files, features: withCatalog(dir, Object.fromEntries(Object.entries(JSON.parse(script("features.json") ?? "{}") as Record<string, FeatureJson>).map(([name, f]) => [name, ownFile(f, id, files)]))), triedFile: join(dir, "tried.json"), tried: JSON.parse(script("tried.json") ?? "null") as FeatureResults | null,
			system: { ...own, abilities: [...own.abilities.filter((a) => a !== "close-errors"), ...kernelCan(kernelFile)], guest, disks: DISKS, cmdline: d.cmdline, agent: d.agent, folders: d.folders },
			build: { after: script("build/after.sh"), copy: script("build/copy.sh"), cached: script("build/cached.sh"), warm: script("build/warm.sh") },
		};
	});
}

/** A build without the file offers the feature in its layer only, as before the package. */
function ownFile({ own, ...f }: FeatureJson, system: string, files: Map<string, string>): Omit<FeatureSource, "group" | "needs"> {
	if (!own) return f;
	const file = join(process.env.LAYERS ?? "", system, own.file);
	if (!process.env.LAYERS || !existsSync(file)) return { ...f, packages: [] };
	const part = createHash("sha256").update(readFileSync(file)).digest("hex");
	files.set(part, file);
	// package.sh writes beside the file: its version and the KiB that it takes.
	const [version, kib] = readFileSync(file.replace(/deb$/, "version"), "utf8").trim().split(" ");
	return { ...f, own: { part, brings: own.brings, version: version!, size: statSync(file).size, space: Number(kib) * 1024 } };
}

/** Whether the build can make a golden machine of it. Without `template`, all users would get the keys and the journal of the build. */
export const canBeGolden = ({ system: { agent, abilities } }: Package): boolean => ["template", "identity"].every((op) => op in agent.limits) && abilities.includes("save");

/** A trial belongs to these feature definitions and these disk contents. */
export function selectionHash(p: Package, s: Selection): string {
	return createHash("sha256").update(JSON.stringify([p.root.sha256, s.layers, s.features.map((id) => [id, sourceHash(p.features[id]!)])])).digest("hex");
}

/** The last layer of a selection has the names of all its parts: desktop+code.select. */
const isLayerName = (x: unknown): x is string => typeof x === "string" && /^[A-Za-z0-9_][A-Za-z0-9._+-]{0,199}$/.test(x);

/** Read the selection manifests before copying their disks. */
export function selectionInputs(p: Package, root?: string): { selection: Selection; files: string[] }[] {
	if (!root || !existsSync(join(root, p.id))) return [];
	const dir = join(root, p.id), seen = new Set<string>();
	const out = [];
	for (const file of readdirSync(dir).filter((name) => name.endsWith(".json")).sort()) {
		const s = JSON.parse(readFileSync(join(dir, file), "utf8"));
		if (s.schema !== "podos-selection-1") continue;
		if (s.system !== p.id || !isDigest(s.base) || (s.base !== p.root.sha256 && !p.root.id.endsWith("-" + s.base.slice(0, 16)))) throw new Error(`${file}: layers for another base image`);
		if (!Array.isArray(s.features) || !s.features.every(isFileName) || !Array.isArray(s.layers) || !s.layers.length) throw new Error(`${file}: invalid selection`);
		const layers: string[] = [], files: string[] = [];
		for (const part of s.layers) {
			if (!part || !isLayerName(part.name) || !isDigest(part.sha256)) throw new Error(`${file}: invalid layer`);
			layers.push(part.sha256);
			files.push(join(dir, part.name + ".erofs"));
		}
		if (!validLayers(layers, p.root.sha256)) throw new Error(`${file}: invalid layer list`);
		const features = Object.keys(p.features).filter((id) => (p.features[id]!.parts ?? [id]).every((name) => s.features.includes(name))).sort();
		const key = features.join("+");
		// A part that no feature here names would lie on the disk of the user, and nobody would know of it.
		const named = new Set(features.flatMap((id) => p.features[id]!.parts ?? [id])), unknown = s.features.filter((name: string) => !named.has(name));
		if (unknown.length) throw new Error(`${file}: no feature of ${p.id} has ${unknown.join(", ")}`);
		if (!key || seen.has(key) || features.some((id) => p.features[id]!.needs.some((n) => !features.includes(n)))) throw new Error(`${file}: incomplete or repeated selection ${key}`);
		seen.add(key);
		out.push({ selection: { features, layers, golden: null }, files });
	}
	return out;
}

/**
 * What setup offers with a system: the features that the build has installed,
 * started and checked with this very image (make-features.ts). FEATURES=all
 * is for that build itself, which needs them before their numbers are there.
 * A layer brings a feature only to a new Linux. One that also has packages
 * can be added and removed later, so they must have been tried too: with an
 * empty list the page would install nothing, and the build stops.
 */
export function featuresOf(p: Pick<Package, "id" | "root" | "features" | "tried"> & Partial<Pick<Package, "files">>, selections: Selection[], trial: boolean): NonNullable<System["features"]> {
	const { tried } = p, good = tried?.image === p.root.sha256 ? tried.features : {};
	if (tried && tried.image !== p.root.sha256) console.log(`pack: the features of ${p.id} were tried with another image. They are left out: run make-features.ts.`);
	const none = { bytes: 0, space: 0, seconds: 0 }, out: NonNullable<System["features"]> = {};
	const pending = new Map<string, (typeof out)[string]>();
	for (const [id, f] of Object.entries(p.features)) {
		const tested = good[id]?.of === sourceHash(f) ? good[id] : null;
		const has = tested ?? (trial ? none : null);
		const covered = selections.some((s) => s.features.includes(id));
		if (!has && covered && f.packages.length) throw new Error(`${id} of ${p.id}: its layer is there, but nobody has tried its packages with this image. Run make-features.ts ${p.id}:${id}`);
		if (!f.packages.length && !f.on && !f.parts && !f.check?.length) throw new Error(`${id} of ${p.id}: no packages, no layer, no switch and no test, so nobody would get anything`);
		// `parts` without packages: only a layer brings it.
		if (!covered && (!has || f.parts && !f.packages.length)) continue;
		const { parts: _, ...own } = f;
		pending.set(id, { ...own, ...(covered && tested && !own.packages.length ? { onBase: true } : {}), packages: own.packages, layer: null, packs: [], bytes: (has?.bytes ?? 0) + (f.own ? statSync(p.files!.get(f.own.part)!).size : 0), space: has?.space ?? 0, seconds: has?.seconds ?? 0 });
	}
	// A dependency can follow its feature in the source file.
	while (pending.size) {
		const before = pending.size;
		for (const [id, feature] of pending) {
			if (!feature.needs.every((need) => Object.hasOwn(out, need))) continue;
			out[id] = feature;
			pending.delete(id);
		}
		if (pending.size === before) break;
	}
	return out;
}
