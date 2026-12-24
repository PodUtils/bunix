// SPDX-License-Identifier: 0BSD
// A layer of a machine is not whole, and its bytes do not come: they are not
// on the drive any more, and the site or the line does not give them. Linux
// starts without it only when the user wants that, and then as the plain image
// with none of the layers. A new machine waits: its disk belongs to all of its
// layers from the first start on.
//
// The root cannot stay on the disk in that state. A file that the image and
// the missing layer both have (the list of the packages, /etc/passwd, caches)
// would come to the disk from the image with its first change, and hide the
// one of the layer for ever. So the guest itself puts the root in memory.

import { CodedError, faultOf } from "../../mem/src/codes.ts";
import type { Machine } from "../../mem/src/machine.ts";
import { NEW_LOGIN } from "./new-login.ts";
import type { Digest, Release, System } from "./release.ts";

/** The features that a new Linux has not when these layers do not come: theirs, and those that need them. */
export function goneWith(r: Release, p: System, missing: readonly Digest[]): string[] {
	const { layered = [] } = p, of = (d: Digest) => r.parts[d]?.of ?? [];
	// The last layer has what belongs to all of them, such as the list of the packages.
	if (missing.some((d) => !of(d).length)) return layered;
	const gone = new Set(missing.flatMap(of));
	for (let n = 0; n !== gone.size;) {
		n = gone.size;
		for (const id of layered) if (p.features?.[id]?.needs.some((x) => gone.has(x))) gone.add(id);
	}
	return layered.filter((id) => gone.has(id));
}

/**
 * The homes of the user come from the disk all the same, and what is written
 * there stays: no layer has files in them. The console gets a new login,
 * because its shell began in the other home.
 */
const HOMES = `for u in /data/distros/*/upper; do :; done
[ -d $u/home ] && ! mountpoint -q /home || exit 0
w=\${u%/upper}/work-home
rm -rf $w && mkdir -p $w && mount -t overlay -o lowerdir=/run/kw-lower/kw/distro/home,upperdir=$u/home,workdir=$w homes /home || exit 1
${NEW_LOGIN}`;

/** In place of the features, when nobody knows them: a saved copy of a site that this one does not know. The page must say all the same what it leaves out. */
export const UNNAMED = "layers";
/** Whose files a layer has. */
export const ownersOf = (r: Release, p: System, d: Digest): string[] => {
	const { layered = [] } = p, of = r.parts[d]?.of ?? [];
	return of.length ? of : layered.length ? layered : [UNNAMED];
};

/** What the user says: true is a start without `all`, because the files of `missing` do not come. */
export type Decide = (missing: string[], all: string[]) => Promise<boolean>;

/** The machine, and the features that it goes without. */
export interface Opened {
	m: Machine;
	without: string[];
}

/**
 * Open the machine. When a layer is not whole, `decide` hears whose files are
 * missing, and all features of a start without them. True: start so. False:
 * try again. Not there: that is an error.
 *
 * Such a start has no layer at all. What one layer brings changes files that
 * the others share: the list of the packages, links, an older package under a
 * newer one. Only the plain image, or all layers, fit together in each system.
 */
export async function openWithout(r: Release, p: System, open: (without: Digest[]) => Promise<Machine>, decide: Decide | undefined, log: (line: string) => void): Promise<Opened> {
	const { layers = [], layered } = p, all = layered?.length ? layered : [UNNAMED];
	for (let left: Digest[] = []; ;) try {
		const m = await open(left);
		if (!left.length) return { m, without: [] };
		// Nobody works before the homes are there.
		await m.ready;
		const { exitCode, stderr } = await m.exec({ file: "/bin/sh", args: ["-c", HOMES], timeout: 60_000 });
		if (exitCode === 0) return { m, without: all };
		m.close();
		throw new CodedError("guest-refused", `the homes: ${exitCode} ${stderr}`);
	} catch (e) {
		const { code, detail } = faultOf(e);
		if (code !== "layer-missing" || !decide || left.length || !layers.length) throw e;
		const owners = new Set(detail.split(" ").flatMap((d) => ownersOf(r, p, d))), missing = all.filter((id) => owners.has(id));
		log(`${missing.join(", ")}: not whole. Start without ${all.join(", ")}?`);
		left = await decide(missing, all) ? layers : [];
	}
}
