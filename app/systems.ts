// SPDX-License-Identifier: 0BSD
// Reads the system packages of a build (systems/README.md). SYSTEMS is a list
// of directories with ":" between them (Windows: ";"); the first one is what a new user gets.

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import type { Ability, DiskRole, Feature, GuestAgent, System } from "./src/release.ts";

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

/** features.json of a system: what a feature is. Its sizes and its time come from the build. */
export type FeatureSource = Omit<Feature, "layer" | "packs" | "bytes" | "space" | "seconds">;
/** What make-features.ts found, for one image: tried.json beside features.json. With another image nothing in it counts. */
export interface FeatureResults {
	image: string;
	/** `of`: the hash of the source of the feature (sourceHash). With another package or another check the trial says nothing. */
	features: Record<string, Pick<Feature, "bytes" | "space" | "seconds"> & { of: string }>;
}
export const sourceHash = (f: FeatureSource): string => createHash("sha256").update(JSON.stringify(f)).digest("hex");

export interface Package {
	id: string;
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
		return {
			id, image: imageFile, kernel: kernelFile, root: d.root, features: JSON.parse(script("features.json") ?? "{}") as Package["features"], triedFile: join(dir, "tried.json"), tried: JSON.parse(script("tried.json") ?? "null") as FeatureResults | null,
			system: { ...own, abilities: [...own.abilities.filter((a) => a !== "close-errors"), ...kernelCan(kernelFile)], guest, disks: DISKS, cmdline: d.cmdline, agent: d.agent, folders: d.folders },
			build: { after: script("build/after.sh"), copy: script("build/copy.sh"), cached: script("build/cached.sh"), warm: script("build/warm.sh") },
		};
	});
}

/** Whether the build can make a golden machine of it. Without `template`, all users would get the keys and the journal of the build. */
export const canBeGolden = ({ system: { agent, abilities } }: Package): boolean => ["template", "identity"].every((op) => op in agent.limits) && abilities.includes("save");
