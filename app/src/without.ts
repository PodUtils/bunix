// SPDX-License-Identifier: 0BSD
// A layer of a machine is not whole, and its bytes do not come: they are not
// on the drive any more, and the site or the line does not give them. Linux
// starts without the programs in it only when the user wants that, and never
// with a part of them. A new machine waits: its disk belongs to all of its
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
 * The last layer has the list of all packages, also of those that are gone.
 * Each package has the names of its files in the layer of its own program: what
 * has no such file is not here, and goes from the list before anybody works.
 * Pacman needs nothing of this: it has a directory for each package.
 */
const PACKAGES = `d=/var/lib/dpkg
[ ! -f $d/status ] || { ls $d/info | awk -v ORS='\\n\\n' '
function v(k) { return match("\\n" $0, "\\n" k ": [^\\n]*") ? substr($0, RSTART + length(k) + 2, RLENGTH - length(k) - 3) : "" }
NR == FNR { if (sub(/\\.list$/, "")) has[$0]; next }
v("Status") !~ / installed$/ || v("Package") in has || (v("Package") ":" v("Architecture")) in has
' - RS= $d/status >$d/status-new && [ -s $d/status-new ] && mv $d/status-new $d/status; }`;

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

/** The machine, and the features that it goes without. */
export interface Opened {
	m: Machine;
	without: string[];
}

/** Open the machine. When a layer is not whole, `decide` says for these features: true, start without them; false, try again. Not there: that is an error. */
export async function openWithout(r: Release, p: System, open: (without: Digest[]) => Promise<Machine>, decide: ((features: string[]) => Promise<boolean>) | undefined, log: (line: string) => void): Promise<Opened> {
	for (let left = { layers: [] as Digest[], features: [] as string[] }; ;) try {
		const m = await open(left.layers);
		if (!left.layers.length) return { m, without: [] };
		// Nobody works before the homes are there.
		await m.ready;
		const { exitCode, stderr } = await m.exec({ file: "/bin/sh", args: ["-c", `${PACKAGES}\n${HOMES}`], timeout: 60_000 });
		if (exitCode === 0) return { m, without: left.features };
		m.close();
		throw new CodedError("guest-refused", `the homes: ${exitCode} ${stderr}`);
	} catch (e) {
		const { code, detail } = faultOf(e), more = code === "layer-missing" ? leftOut(r, p, [...left.layers, ...detail.split(" ")]) : null;
		// What was left out already cannot be missing once more.
		if (!more || !decide || more.layers.length <= left.layers.length) throw e;
		log(`without ${more.features.join(", ")}?`);
		left = await decide(more.features) ? more : { layers: [], features: [] };
	}
}
