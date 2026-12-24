// SPDX-License-Identifier: 0BSD
// The releases that the site publishes, and which of them a disk needs.
//
// A saved file or a copy in a folder names only the image that its disk lies
// on. All that steers the page and the kernel comes from here: the kernel,
// the scripts, the command line, the guest program, the hashes of the image.
// So nobody but the site can choose them.

import { PROTOCOL } from "../../mem/src/protocol.ts";
import { CodedError } from "../../mem/src/codes.ts";
import type { Content } from "./content.ts";
import type { About } from "./envelope.ts";
import type { Machines } from "./machines.ts";
import { isDigest, onImage, partsOf, pieceName, type Digest, type Named, type Part, type Release, type System } from "./release.ts";

/** releases.json. The build writes the first one, and each publishing adds to it (deploy/). */
export interface Published {
	format: 1;
	/** All releases that were ever public, the newest first. */
	releases: Digest[];
	/** The builds of the page whose scripts are still there. */
	builds: string[];
	/** For each image: the newest release that has it. */
	images: Record<Digest, Digest>;
	/** Whole old pages, for the machines that they made. Only the host has them. */
	versions?: { protocol: number; build: string; release: Digest }[];
}

/** What a machine from outside says that it needs. */
type Wanted = Pick<About, "image" | "system">;

/** The release of a machine that comes from outside, and its system in it. */
export interface Fit {
	release: Release;
	system: string;
}

/** The name of the system with this image. Several can have the same one: then the name decides. */
function systemOf(r: Release, { image, system }: Wanted): string | undefined {
	const all = Object.keys(r.systems).filter((id) => r.systems[id]!.image === image);
	return all.find((id) => id === system) ?? all[0];
}

/** The release in the list with this image. */
async function listed(image: Digest, content: Content): Promise<Digest | null> {
	const list: Partial<Published> | null = await content.top<Published>("releases.json").catch(() => null), { images, releases } = list ?? {};
	const name = images && typeof images === "object" && Object.hasOwn(images, image) ? images[image] : null;
	return isDigest(name) && Array.isArray(releases) && releases.includes(name) ? name : null;
}

/** The kernel of the site under this system. Null: the page cannot run it. */
function usable(release: Release, system: string): Fit | null {
	return release.systems[system]!.protocol === PROTOCOL ? { release, system } : null;
}

/** Resolve a published image first. A small import can also use an image named by a ready local machine. */
export async function releaseFor(about: Wanted, newest: Release, content: Content, machines?: Pick<Machines, "list" | "release">): Promise<Fit | null> {
	const now = systemOf(newest, about);
	if (now) return usable(newest, now);
	const name = await listed(about.image, content);
	let failure: unknown;
	if (name) {
		try {
			const old = await content.release(name), system = systemOf(old, about);
			if (system) return usable(onImage(newest, old, system), system);
		} catch (e) {
			if (!machines) throw e;
			failure = e;
		}
	}
	if (machines) for (const record of await machines.list()) {
		const local = await machines.release(record.id).catch(() => null);
		if (local?.systems[record.system]?.image !== about.image) continue;
		const p = local.parts[about.image];
		if (p?.role !== "image" || !p.chunks || !isDigest(p.tree)) continue;
		// Only the image description comes from this machine. The current site supplies the programs.
		return releaseWith({ digest: about.image, bytes: p.bytes, chunks: p.chunks, tree: p.tree }, about, newest);
	}
	if (failure) throw failure;
	return null;
}

/** Bytes of a piece in the names of the files. The site does not have these files. */
const PIECE = 1 << 20;

/**
 * A release for an image that the site does not know and that a file brings.
 * The image is data for the guest, and `image` has what the page computed
 * from its bytes. All else is that of the newest release, so Linux starts
 * cold from its disk. Null: the page cannot run it.
 */
export function releaseWith(image: Pick<Named, "digest" | "bytes" | "chunks" | "tree">, about: Pick<About, "system">, newest: Release): Fit | null {
	const { digest, bytes, chunks, tree } = image, { system } = about;
	if (newest.parts[digest]) throw new CodedError("content-damaged", `${digest} is no image`);
	if (!Object.hasOwn(newest.systems, system)) throw new CodedError("content-missing", `the site has no system ${system}`);
	const files = Array.from({ length: Math.ceil(bytes / PIECE) }, (_, i) => pieceName(i, PIECE)), own: Part = { role: "image", need: "offline", bytes, files, piece: PIECE, chunks, tree, own: true };
	const s: System = { ...newest.systems[system]!, image: digest, golden: null, packs: [] };
	const release: Release = { ...newest, system, systems: { [system]: s }, parts: Object.fromEntries(partsOf(s).map((d) => [d, d === digest ? own : newest.parts[d]!])) };
	return usable(release, system);
}

/** The cache with the small files of a build, without the number of the build. Registrations on one origin share the storage of caches. */
export const shellCache = (scope: string): string => `bunix-site:${encodeURIComponent(scope)}:`;
