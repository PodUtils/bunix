// SPDX-License-Identifier: 0BSD
// A package of ours for a Linux that is there: the desktop, which a new Linux
// has in a layer. The package manager of the system gets what it needs from
// its own servers; then our file goes in. Linux gets no other source of
// packages and no key. Each step can run again after a cut: the file stays in
// Linux until all is done, and a new unpacking heals a torn one.

import { CodedError } from "../../../mem/src/codes.ts";
import type { Machine } from "../../../mem/src/machine.ts";
import type { Feature } from "../release.ts";
import { cleanRemovedMarks } from "./remove-marks.ts";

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

const HAD = "dpkg-query -W -f '${db:Status-Abbrev} ${Package}\\n' | awk '$1 ~ /^[ih]i/ { print $2 }' | LC_ALL=C sort -u";
/** What was there before our package and what it needs came. Written once, before the first of them. */
const BEFORE = `mkdir -p ${DIR} && [ -e ${DIR}/had ] || { ${HAD} >${DIR}/had.new && mv ${DIR}/had.new ${DIR}/had; }`;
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
for update in /var/lib/dpkg/updates/[0-9]*; do
	[ ! -f "$update" ] || { dpkg --force-confold --force-confdef --configure -a; exit $?; }
done`;
/** Our package is not known to apt at all any more: what only it needed still goes. */
export const AUTOREMOVE = `export LC_ALL=C DEBIAN_FRONTEND=noninteractive; apt-get -y -q --auto-remove purge -o DPkg::Lock::Timeout=300`;
/**
 * apt installs our file and what it needs in one step, so that only our
 * package is a choice of the user in apt, and what comes for it is not. What
 * the user asks apt for stays theirs, also after a cut. What our package needs
 * and was not there before is written down: only that goes with it again.
 */
export const INSTALL = `set -e
export LC_ALL=C DEBIAN_FRONTEND=noninteractive APT_LISTCHANGES_FRONTEND=none
cd ${DIR}
# The progress has a number of its own: with 1, apt does not show what dpkg says.
# dpkg stops in the middle on a full disk, so there is a look at the room before it starts. Images differ in theirs.
cat >room <<'R'
need=0
while read -r f; do [ ! -f "$f" ] || need=$((need + $(dpkg-deb -f "$f" Installed-Size || echo 0))); done
n=$(stat -f -c '%a %S' /)
free=$((\${n% *} * (\${n#* } / 1024)))
[ $((need + need / 20 + 1024)) -le "$free" ] || { echo "No space left: the packages need $need KiB on the disk, and $free KiB are free." >&2; exit 1; }
R
a() { apt-get -y -q --no-install-recommends -o APT::Status-Fd=3 --no-remove -o Dpkg::Progress-Fancy=0 -o Dpkg::Use-Pty=0 -o DPkg::Lock::Timeout=300 \\
	-o Dpkg::Options::=--force-confold -o Dpkg::Options::=--force-confdef \\
	-o DPkg::Pre-Install-Pkgs::="sh ${DIR}/room" install ./package.deb 3>&1; }
# The lists of the image can be older than the archive. What apt says is kept in memory: the disk can be full.
said=/run/bunix-apt-said
if a 2>$said; then cat $said >&2
else cat $said >&2; ! grep -qi 'no space left\\|enough free space' $said && apt-get -q update && a || exit 100
fi
apt-cache depends --recurse --installed --no-recommends --no-suggests --no-conflicts --no-breaks --no-replaces --no-enhances bunix-desktop | grep '^[a-z0-9]' | sed 's/:.*//' | sort -u >needs
${HAD} >now
comm -23 now had | comm -12 - needs | sort -u - /dev/null >new
touch ../desktop-brought
sort -u new ../desktop-brought >brought && mv brought ../desktop-brought
# Not apt-get clean: the parsed lists stay.
find /var/cache/apt/archives -type f ! -name lock -delete
rm -f package.deb had needs now new room $said
rmdir --ignore-fail-on-non-empty ${DIR}
sync`;

/** apt drops automatic marks before dpkg finishes. Keep the user's marks across a cut. */
const REMOVE = `set -eu
export LC_ALL=C
state=/var/lib/bunix
d=$(mktemp -d /run/bunix-remove.XXXXXX)
trap 'rm -r "$d"' EXIT
eval "$(apt-config shell marks Dir::State::extended_states/f status Dir::State::status/f)"
if [ -f "$marks" ]; then cp "$marks" "$d/before"; else : >"$d/before"; fi
cp "$d/before" "$d/marks"
cp "$status" "$d/status"
export BUNIX_APT_MARKS="$marks" BUNIX_DPKG_STATUS="$status"
cat >"$d/check" <<'CHECK'
#!/bin/sh
dir=\${0%/*}
if [ -f "$BUNIX_APT_MARKS" ]; then cmp -s "$BUNIX_APT_MARKS" "$dir/before"; else [ ! -s "$dir/before" ]; fi &&
cmp -s "$BUNIX_DPKG_STATUS" "$dir/status" || { echo "The package selections changed. Try again." >&2; exit 1; }
CHECK
chmod 700 "$d/check"
printf 'Dir::State::extended_states "%s/marks";\\n' "$d" >"$d/apt.conf"
printf 'DPkg::Pre-Invoke:: "%s/check";\\n' "$d" >>"$d/apt.conf"
export APT_CONFIG="$d/apt.conf"
eval "$(apt-config shell working Dir::State::extended_states/f)"
[ "$working" = "$d/marks" ] || { echo "apt could not use the temporary package marks" >&2; exit 1; }
# A previous version held some packages in the real marks file.
[ ! -s "$state/desktop-keep" ] || xargs apt-mark auto <"$state/desktop-keep" >/dev/null
# Protect automatic packages that the desktop installation did not bring.
p=bunix-desktop; dpkg-query -W $p >/dev/null 2>&1 || p=
apt-get -s --auto-remove remove $p >"$d/plan"
awk '$1 == "Remv" && $2 != "bunix-desktop" { print $2 }' "$d/plan" | sed 's/:.*//' | sort -u >"$d/names"
: >"$d/brought"; [ ! -e "$state/desktop-brought" ] || sort -u "$state/desktop-brought" >"$d/brought"
comm -23 "$d/names" "$d/brought" >"$d/keep"
[ ! -s "$d/keep" ] || xargs apt-mark manual <"$d/keep" >/dev/null
"$@"`;

export const removal = (file: string, args: string[]) => ({ file: "/bin/sh", args: ["-c", REMOVE, "sh", file, ...args] });

/** After a successful removal, report the desktop packages the user chose to keep. */
const FREE = `set -e
export LC_ALL=C
[ -d /var/lib/bunix ] || { echo "?"; exit 0; }
cd /var/lib/bunix
[ ! -s desktop-keep ] || xargs apt-mark auto <desktop-keep >/dev/null
rm -f desktop-keep
case $(dpkg-query -W -f '\${db:Status-Abbrev}' bunix-desktop 2>/dev/null) in [ih]?*) exit 0 ;; esac
[ -e desktop-brought ] || { echo "?"; exit 0; }
apt-mark showmanual | sed 's/:.*//' | sort -u >desktop-manual
sort -u desktop-brought | comm -12 - desktop-manual
${cleanRemovedMarks}
rm -f desktop-manual desktop-brought`;

const sh = async (m: Machine, script: string, args: string[], timeout: number): Promise<string> => {
	const r = await m.exec({ file: "/bin/sh", args: ["-c", "export LC_ALL=C\n" + script, "sh", ...args], timeout });
	if (r.exitCode === 0) return r.stdout;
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

export const before = async (m: Machine): Promise<void> => void await sh(m, BEFORE, [], 60_000);
/** A cut can leave an automatic mark for a package that dpkg already removed. */
export const cleanMarks = async (m: Machine): Promise<void> => void await sh(m, cleanRemovedMarks, [], 60_000);
export const free = async (m: Machine): Promise<string[]> => (await sh(m, FREE, [], 180_000)).split("\n").filter(Boolean);
/** Nothing is torn: nothing happens. */
export const heal = async (m: Machine): Promise<void> => void await sh(m, HEAL, [], 300_000);

/** The file goes to Linux in pieces, and Linux compares its hash. */
export async function bring(m: Machine, own: NonNullable<Feature["own"]>, bytes: Uint8Array): Promise<void> {
	for (let at = 0; at < bytes.length; at += PIECE) await sh(m, PUT, [btoa(String.fromCharCode(...bytes.subarray(at, at + PIECE))), String(at)], 60_000);
	await sh(m, WHOLE, [own.part], 60_000);
}
