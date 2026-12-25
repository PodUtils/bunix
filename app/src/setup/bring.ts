// SPDX-License-Identifier: 0BSD
// A package of ours for a Linux that is there: the desktop, which a new Linux
// has in a layer. The package manager of the system gets what it needs from
// its own servers; then our file goes in. Linux gets no other source of
// packages and no key. Each step can run again after a cut: the file stays in
// Linux until all is done, and a new unpacking heals a torn one.

import { CodedError } from "../../../mem/src/codes.ts";
import type { Machine } from "../../../mem/src/machine.ts";
import type { Feature } from "../release.ts";

/** One call to Linux takes 64 KB with its arguments; base64 makes 4 of 3. */
const PIECE = 45_000;
const DIR = "/var/lib/bunix/desktop-install";

/** Free space inside Linux when the package manager fills a guest filesystem. */
export class LinuxSpaceError extends CodedError {
	readonly inLinux = true;
	constructor(detail: string) {
		super("disk-full", detail);
	}
}

/** The names of `brings` that the user has chosen already: they stay when ours goes. Written once, before the first of them comes. */
const BEFORE = `mkdir -p ${DIR} && [ -e ${DIR}/chosen ] || { apt-mark showmanual "$@" >${DIR}/chosen.new && mv ${DIR}/chosen.new ${DIR}/chosen; }`;
const PUT = `[ "$2" != 0 ] || : >${DIR}/package.new
printf %s "$1" | base64 -d >>${DIR}/package.new`;
/** dpkg stops in the middle on a full disk, so there is a look at the room first. */
const WHOLE = `cd ${DIR} && echo "$1  package.new" | sha256sum -c --quiet && sync package.new && mv package.new package.deb || exit 1
need=$(dpkg-deb -f package.deb Installed-Size) free=$(df -Pk / | awk 'NR == 2 { print $4 }')
[ $((need + 4096)) -lt "$free" ] || { echo "No space left: the package needs $need KiB, and $free KiB are free." >&2; exit 28; }`;
/**
 * A cut in an installation leaves packages that are not finished, and apt
 * refuses everything until they are. dpkg finishes them. A torn package of
 * ours needs its file again, which comes from no server: it is still here.
 * The repair of the system itself goes first (guest-repair.service).
 */
const HEAL = `command -v dpkg >/dev/null || exit 0
n=0; while pgrep -x 'dpkg|apt|apt-get' >/dev/null && [ $n -lt 120 ]; do sleep 1; n=$((n + 1)); done
if [ -s ${DIR}/package.deb ]; then
	case $(dpkg-query -W -f '\${db:Status-Abbrev}' "$(dpkg-deb -f ${DIR}/package.deb Package)" 2>/dev/null) in
	'' | un* | ii* | rc*) ;;
	*) dpkg --force-depends --force-confold --force-confdef -i ${DIR}/package.deb ;;
	esac
fi
[ -z "$(ls /var/lib/dpkg/updates)$(dpkg --audit)" ] || dpkg --force-confold --force-confdef --configure -a`;
/** What came only for our package is not a choice of the user, so it goes with it. */
export const INSTALL = `set -e
export LC_ALL=C
cd ${DIR}
dpkg --force-confold --force-confdef -i package.deb
for p; do grep -qxF "$p" chosen || echo "$p"; done | xargs -r apt-mark auto
rm -f package.deb chosen
rmdir --ignore-fail-on-non-empty ${DIR}`;

const sh = async (m: Machine, script: string, args: string[], timeout: number): Promise<void> => {
	const r = await m.exec({ file: "/bin/sh", args: ["-c", "export LC_ALL=C\n" + script, "sh", ...args], timeout });
	if (r.exitCode === 0) return;
	const detail = `the package of ours: ${r.exitCode}: ${r.stderr.slice(-300)}`;
	if (/no space left/i.test(r.stderr)) throw new LinuxSpaceError(detail);
	throw new CodedError("guest-refused", detail);
};

/** The desktop that this Linux has: of the package, else of its layer. "0": a layer from before versions. "": none. */
const VERSION = `s=$(dpkg-query -W -f '\${db:Status-Abbrev}|\${Version}' bunix-desktop 2>/dev/null)
case $s in ii*) echo "\${s#*|}" ;; [ih][HUFWt]*) echo 0 ;; *) cat /usr/share/bunix/desktop-version 2>/dev/null || { [ ! -x /usr/lib/podos/web-desktop-agent ] || echo 0; } ;; esac`;
export async function desktopVersion(m: Machine, timeout = 10_000): Promise<string> {
	const r = await m.exec({ file: "/bin/sh", args: ["-c", VERSION], timeout });
	if (r.exitCode !== 0) throw new CodedError("guest-refused", `the version of the desktop: ${r.exitCode}: ${r.stderr.slice(-300)}`);
	return r.stdout.trim();
}
/** A version is "TIME+SUM": the time of its source, and a sum over its files. */
export const newer = (offered: string, has: string): boolean => {
	const [time, sum] = offered.split("+"), [was, old] = has.split("+");
	// The sum is over the files. The time only says which of two is the later one.
	return !!has && sum !== old && (Number(time) || 0) > (Number(was) || 0);
};

export const before = (m: Machine, brings: string[]): Promise<void> => sh(m, BEFORE, brings, 60_000);
/** Nothing is torn: nothing happens. */
export const heal = (m: Machine): Promise<void> => sh(m, HEAL, [], 300_000);

/** The file goes to Linux in pieces, and Linux compares its hash. */
export async function bring(m: Machine, own: NonNullable<Feature["own"]>, bytes: Uint8Array): Promise<void> {
	for (let at = 0; at < bytes.length; at += PIECE) await sh(m, PUT, [btoa(String.fromCharCode(...bytes.subarray(at, at + PIECE))), String(at)], 60_000);
	await sh(m, WHOLE, [own.part], 60_000);
}
