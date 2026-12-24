// SPDX-License-Identifier: 0BSD
// A layer of a machine is not whole, and its bytes do not come: they are not
// on the drive any more, and the site or the line does not give them. Linux
// starts without the programs in it, never with a part of them. The files of
// the user are there, and the next start tries to get the layer again. A new
// machine waits: its disk belongs to all of its layers from the first start on.

import { faultOf } from "../../mem/src/codes.ts";
import type { Machine } from "../../mem/src/machine.ts";
import { NEW_LOGIN } from "./new-login.ts";
import type { Digest, Release, System } from "./release.ts";

/** The layers that cannot be used without these ones, and the features that are gone with them. */
export function leftOut(r: Release, p: System, missing: readonly Digest[]): { layers: Digest[]; features: string[] } {
	const { layers = [], layered = [] } = p, of = (d: Digest) => r.parts[d]?.of ?? [];
	// The last layer has what belongs to all of them, such as the list of the packages. Without it none can be used.
	if (missing.some((d) => !of(d).length)) return { layers, features: layered };
	const gone = new Set(missing.flatMap(of));
	for (let n = 0; n !== gone.size;) {
		n = gone.size;
		for (const id of layered) if (p.features?.[id]?.needs.some((x) => gone.has(x))) gone.add(id);
	}
	const lost = layers.filter((d) => of(d).some((id) => gone.has(id)));
	if (layers.every((d) => lost.includes(d) || !of(d).length)) return { layers, features: layered };
	return { layers: lost, features: layered.filter((id) => gone.has(id)) };
}

/**
 * With other layers than those of its disk, the guest puts a root in memory in
 * the place of the changes on the disk: nothing can spoil them. The homes of
 * the user come from the disk all the same, and what is written there stays.
 * The console gets a new login, because its shell began in the other home.
 */
const HOMES = `for u in /data/distros/*/upper; do :; done
[ -d $u/home ] && ! mountpoint -q /home || exit 0
w=\${u%/upper}/work-home
rm -rf $w && mkdir -p $w && mount -t overlay -o lowerdir=/run/kw-lower/kw/distro/home,upperdir=$u/home,workdir=$w homes /home || exit 1
${NEW_LOGIN}`;

/** Open the machine, without what is not whole. `lost`: these features are not there in this start. */
export async function openWithout(r: Release, p: System, open: (without: Digest[]) => Promise<Machine>, lost: (features: string[]) => void, log: (line: string) => void): Promise<Machine> {
	const all: Digest[] = [];
	for (;;) try {
		const m = await open(all);
		if (all.length) void m.ready.then(() => m.exec({ file: "/bin/sh", args: ["-c", HOMES], timeout: 60_000 })).then((r) => { if (r.exitCode) throw new Error(`homes: ${r.exitCode} ${r.stderr}`); }).catch((e: Error) => log(e.message));
		return m;
	} catch (e) {
		const { code, detail } = faultOf(e), more = code === "layer-missing" ? leftOut(r, p, [...all, ...detail.split(" ")]) : null;
		// Each round leaves out more, so this ends.
		if (!more || more.layers.length <= all.length) throw e;
		all.splice(0, all.length, ...more.layers);
		lost(more.features);
	}
}
