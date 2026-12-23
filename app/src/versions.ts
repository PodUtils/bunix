// SPDX-License-Identifier: 0BSD
// Machines that an older version of the page made. They start with that
// version, which the site keeps under v/BUILD/ (deploy/): nothing of them is
// converted. The old page is old code in the same origin. Its clean-up removes
// each image that no machine of its own form needs. So the two never share a
// directory:
//
//   the first public versions (protocol 1)   machines/, c/, the caches "bunix-content" and "bunix-page-..."
//   this one                                 machines-2/, images/, the caches "bunix-parts" and "bunix-shell-..."
//
// A later page that changes the form of a record, or of what is beside it,
// takes new names too.

import { PROTOCOL } from "../../mem/src/protocol.ts";
import type { Content } from "./content.ts";
import { isId, type MachineId } from "./machines.ts";
import { isDigest, type Digest, type Release } from "./release.ts";

const MACHINES = "machines", IMAGES = "c", CACHE = "bunix-content";
/** The caches of the old pages themselves. Their service worker removes each other cache with this start. */
const PAGES = "bunix-page-";

type Dir = FileSystemDirectoryHandle;
type Listed = Dir & { keys(): AsyncIterable<string> };

/** A machine that needs another version of the page. */
export interface OldMachine {
	id: MachineId;
	/** ms since the epoch. */
	used: number;
	protocol: number;
	release: Digest | null;
}

/** An entry of releases.json. */
interface Version {
	protocol: number;
	build: string;
	release: Digest;
}

const gone = (e: unknown) => (e as Error)?.name === "NotFoundError";

/**
 * The machines of the first public versions, the last used one first. This
 * only reads. `bad` gets the id of each machine whose record cannot be read:
 * its disk can still be there.
 */
export async function oldMachines(root: Dir, bad: (id: MachineId) => void = () => {}): Promise<OldMachine[]> {
	const out: OldMachine[] = [];
	let top: Listed;
	try {
		top = await root.getDirectoryHandle(MACHINES) as Listed;
	} catch (e) {
		if (gone(e)) return out;
		throw e;
	}
	for await (const id of top.keys()) {
		if (!isId(id)) continue;
		let r: Record<string, unknown> | null = null;
		try {
			r = JSON.parse(await (await (await (await top.getDirectoryHandle(id)).getFileHandle("machine.json")).getFile()).text()) as Record<string, unknown> | null;
		} catch (e) {
			// Without a record it is work that was cut.
			if (!gone(e)) bad(id);
		}
		if (r?.state === "ready") out.push({ id, used: Number(r.used) || 0, protocol: 1, release: isDigest(r.release) ? r.release : null });
	}
	return out.sort((a, b) => b.used - a.used);
}

/** For how long no old machine must be there before the content of the old versions goes (ms). */
const EMPTY_MS = 30 * 86_400_000;

/**
 * Remove what the old versions kept for their machines, a month after the
 * last of these. Not at once: an old page that is open can make a machine at
 * any moment, and it knows no lock that would tell us. `since`: when a visit
 * first saw no old machine, or null. The result is the new value of it.
 */
export async function dropOldContent(root: Dir, since: number | null, store: Pick<CacheStorage, "delete" | "keys"> = caches, now = Date.now()): Promise<number | null> {
	try {
		// A directory without a record can be a machine that the old page makes now.
		for await (const _ of (await root.getDirectoryHandle(MACHINES) as Listed).keys()) return null;
	} catch (e) {
		if (!gone(e)) throw e;
	}
	if (since === null || since > now) return now;
	if (now - since < EMPTY_MS) return since;
	for (const k of await store.keys()) if (k === CACHE || k.startsWith(PAGES)) await store.delete(k);
	await root.removeEntry(IMAGES, { recursive: true }).catch((e) => { if (!gone(e)) throw e; });
	return since;
}

/** Whether this page speaks to the runtime of the release. */
export const runsHere = (r: Release, system: string): boolean => r.systems[system]?.protocol === PROTOCOL;

/**
 * The address of the page that made this machine, relative to this page:
 * the version with the same release, or else the newest one with the same
 * protocol. Null: the site does not have it, or there is no internet.
 */
export async function versionFor(m: Pick<OldMachine, "protocol" | "release">, content: Content): Promise<string | null> {
	const list = await content.top<{ versions?: unknown }>("releases.json").catch(() => null), all = (Array.isArray(list?.versions) ? list.versions : []) as Partial<Version>[];
	const good = all.filter((v): v is Version => !!v && typeof v.build === "string" && /^[0-9a-f]{12}$/.test(v.build) && v.protocol === m.protocol);
	const v = good.find((v) => m.release !== null && v.release === m.release) ?? good[0], path = v ? `v/${v.build}/` : null;
	return path && await content.there(path) ? path : null;
}
