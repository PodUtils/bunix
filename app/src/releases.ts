// SPDX-License-Identifier: 0BSD
// The releases that the site publishes, and which of them a disk needs.
//
// A saved file or a copy in a folder names only the image and the layers that
// its disk lies on. All that steers the page and the kernel comes from here: the kernel,
// the scripts, the command line, the guest program, the hashes of the image.
// So nobody but the site can choose them.

import { sameList, screenFor, withSelection } from "../systems/layers.ts";
import { PROTOCOL } from "../../mem/src/protocol.ts";
import { CodedError } from "../../mem/src/codes.ts";
import type { Content } from "./content.ts";
import type { About } from "./envelope.ts";
import type { Machines } from "./machines.ts";
import { isDigest, onImage, partsOf, pieceName, type Digest, type Named, type Release, type System } from "./release.ts";

/** releases.json. The build writes the first one, and each publishing adds to it (deploy/). */
export interface Published {
	format: 1;
	/** All releases that were ever public, the newest first. */
	releases: Digest[];
	/** The builds of the page whose scripts are still there. */
	builds: string[];
	/** For each image, and for each selection of layers (IMAGE/LAYER/LAYER): the newest release that has it. */
	images: Record<string, Digest>;
	/** Whole old pages, for the machines that they made. Only the host has them. */
	versions?: { protocol: number; build: string; release: Digest }[];
}

/** What a machine from outside says that it needs. */
export type Wanted = Pick<About, "image" | "layers" | "system">;
export const sameWanted = (a: Wanted, b: Wanted): boolean => a.system === b.system && a.image === b.image && sameList(a.layers ?? [], b.layers ?? []);

/** Whether releaseWith() can start this one, although the site does not know its image with exactly these layers. */
export const suppliedBy = (newest: Release, { image, layers = [], system }: Wanted): boolean =>
	Object.hasOwn(newest.systems, system) && newest.systems[system]!.protocol === PROTOCOL && [image, ...layers].every((d, i) => (newest.parts[d]?.role ?? (i ? "layer" : "image")) === (i ? "layer" : "image"));

/** The release of a machine that comes from outside, and its system in it. */
export interface Fit {
	release: Release;
	system: string;
}

/** The system with this image and exactly these layers. Several can have the same ones: then the name decides. */
function systemOf(release: Release, { image, layers = [], system: name }: Wanted): Fit | null {
	const all = Object.keys(release.systems).filter((id) => release.systems[id]!.image === image).sort((a, b) => Number(b === name) - Number(a === name));
	for (const system of all) {
		// A Linux with no layers is the plain one: what the site offers beside it, such as a desktop, is not in it.
		if (!layers.length) return { release: withSelection(release, system, null), system };
		const s = release.systems[system]!.selections?.find((x) => sameList(x.layers, layers));
		if (s) return { release: withSelection(release, system, s), system };
	}
	return null;
}

/** The release in the list with this image and these layers. */
async function listed({ image, layers = [] }: Wanted, content: Content): Promise<Digest | null> {
	const list: Partial<Published> | null = await content.top<Published>("releases.json").catch(() => null), { images, releases } = list ?? {}, key = [image, ...layers].join("/");
	const name = images && typeof images === "object" && Object.hasOwn(images, key) ? images[key] : null;
	return isDigest(name) && Array.isArray(releases) && releases.includes(name) ? name : null;
}

/** The kernel of the site under this system. Null: the page cannot run it. */
const usable = (f: Fit): Fit | null => (f.release.systems[f.system]!.protocol === PROTOCOL ? f : null);

/**
 * The newest release whose image and layers this disk lies on, with the kernel of the site now. A published one comes first. A small import can
 * also use what a ready machine of this browser has (`machines`). Null: nobody here knows them.
 */
export async function releaseFor(about: Wanted, newest: Release, content: Content, machines?: Pick<Machines, "list" | "release">): Promise<Fit | null> {
	const now = systemOf(newest, about);
	if (now) return usable(now);
	const name = await listed(about, content);
	let failure: unknown;
	if (name) {
		try {
			const old = systemOf(await content.release(name), about);
			if (old) return usable({ ...old, release: onImage(newest, old.release, old.system) });
		} catch (e) {
			if (!machines) throw e;
			failure = e;
		}
	}
	if (machines) for (const record of await machines.list()) {
		const local = await machines.release(record.id).catch(() => null), s = local?.systems[record.system];
		if (!local || !s || s.image !== about.image || !sameList(s.layers ?? [], about.layers ?? [])) continue;
		const own = [s.image, ...s.layers ?? []].map((d, i) => ({ digest: d, ...local.parts[d]!, fits: local.parts[d]?.role === (i ? "layer" : "image") }));
		if (!own.every((p) => p.fits && p.chunks && isDigest(p.tree))) continue;
		// Only the description of the image and its layers comes from this machine. The current site supplies the programs.
		const [image, ...layers] = own.map(({ digest, bytes, chunks, tree }) => ({ digest, bytes, chunks, tree }));
		return releaseWith(image!, about, newest, layers);
	}
	if (failure) throw failure;
	return null;
}

/** Bytes of a piece in the names of the files. The site does not have these files. */
const PIECE = 1 << 20;

/** What the page computed from the bytes of an image or a layer. */
type Own = Pick<Named, "digest" | "bytes" | "chunks" | "tree">;

/**
 * A release for an image and layers that the site does not know and that a
 * file brings. They are data for the guest. All else is that of the newest
 * release, so Linux starts cold from its disk. Null: the page cannot run it.
 */
export function releaseWith(image: Own, about: Pick<About, "system">, newest: Release, layers: Own[] = []): Fit | null {
	const { system } = about, own: Release["parts"] = {};
	for (const [i, { digest, bytes, chunks, tree }] of [image, ...layers].entries()) {
		const role = i ? "layer" : "image", known = newest.parts[digest];
		// The site can know some of them: the image of now with a layer that it has no more, or a layer of another list.
		if (known && known.role !== role || own[digest]) throw new CodedError("content-damaged", `${digest} is no ${role}`);
		own[digest] = known ?? { role, need: "offline", bytes, files: Array.from({ length: Math.ceil(bytes / PIECE) }, (_, n) => pieceName(n, PIECE)), piece: PIECE, chunks, tree, own: true };
	}
	if (!Object.hasOwn(newest.systems, system)) throw new CodedError("content-missing", `the site has no system ${system}`);
	const { selections: _, ...base } = newest.systems[system]!;
	// With layers that the site does not know, one of them can have a desktop. With none there is none.
	const s: System = { ...base, desktop: screenFor(newest.systems[system]!, layers.length ? ["desktop"] : []), image: image.digest, golden: null, packs: [], ...(layers.length ? { layers: layers.map((l) => l.digest), layered: [] } : {}) };
	return usable({ release: { ...newest, system, systems: { [system]: s }, parts: Object.fromEntries(partsOf(s).map((d) => [d, own[d] ?? newest.parts[d]!])) }, system });
}

/** The cache with the small files of a build, without the number of the build. Registrations on one origin share the storage of caches. */
export const shellCache = (scope: string): string => `bunix-site:${encodeURIComponent(scope)}:`;
