// SPDX-License-Identifier: 0BSD
// A cut in an installation or a removal leaves a Linux with apt half done, and
// apt then refuses everything. Releases up to ten could also say "finished"
// and forget a removal that was cut. dpkg itself still knows what is half done.

import { CodedError } from "../../../mem/src/codes.ts";
import type { Machine } from "../../../mem/src/machine.ts";

/**
 * "cut": the page knows that a change was cut, so what dpkg still has marked
 * for removal goes. "remove": the same, because the user asked. "look": only
 * the repair that apt asks for, and the names of what is marked. Nothing needs
 * the network. The repair of the system itself goes first (guest-repair.service).
 */
export type Finish = "cut" | "remove" | "look";

export const FINISH = `export LC_ALL=C DEBIAN_FRONTEND=noninteractive
command -v dpkg >/dev/null || exit 0
cut() { [ -n "$(ls /var/lib/dpkg/updates)" ]; }
[ "$1" != look ] || cut || grep -qE '^Status: ((deinstall|purge) [a-z-]+ (half-|unpacked|installed|triggers)|[a-z]+ [a-z-]+ half-)' /var/lib/dpkg/status || exit 0
n=0; while pgrep -x 'dpkg|apt|apt-get' >/dev/null && [ $n -lt 120 ]; do sleep 1; n=$((n + 1)); done
pgrep -x 'dpkg|apt|apt-get' >/dev/null && exit 0
! cut && [ -z "$(dpkg --audit)" ] || dpkg --force-confold --force-confdef --configure -a >&2 || :
names=$(dpkg-query -W -f '\${db:Status-Abbrev} \${Package}\\n' | awk '$1 ~ /^(r[HUFWti]|p[HUFWtic])/ { print $2 }')
[ -n "$names" ] || exit 0
if [ "$1" = look ]; then echo "$names"; else dpkg --purge $names 2>&1; fi`;

/** Packages that are not whole. "r" or "p" first: a removal is not finished. */
const HALF = `command -v dpkg-query >/dev/null || exit 0
dpkg-query -W -f '\${db:Status-Abbrev} \${Package}\\n' | awk '$1 !~ /^([ih]i|.[nc])/ { print $1, $2 }'`;

const sh = async (m: Machine, script: string, args: string[], timeout: number): Promise<string> => {
	const r = await m.exec({ file: "/bin/sh", args: ["-c", script, "sh", ...args], timeout });
	if (r.exitCode !== 0) throw new CodedError("guest-refused", `the repair of the packages ended with ${r.exitCode}: ${(r.stderr + r.stdout).slice(-600)}`);
	return r.stdout;
};

/** "look": the names that are still marked for removal. Else what dpkg said. */
export const finish = (m: Machine, how: Finish): Promise<string> => sh(m, FINISH, [how], 300_000);

export const unfinished = async (m: Machine): Promise<{ name: string; removal: boolean }[]> =>
	(await sh(m, HALF, [], 60_000)).split("\n").filter(Boolean).map((l) => ({ name: l.split(" ")[1]!, removal: /^[rp]/.test(l) }));

/** Who holds the lock of the package manager. Empty: nobody. */
const BUSY = `f=/var/lib/dpkg/lock-frontend
[ -e $f ] || exit 0
p=$(awk -v i=":$(stat -c %i $f)" '$6 ~ i "$" { print $5; exit }' /proc/locks)
[ -z "$p" ] || cat /proc/$p/comm`;

export const busy = async (m: Machine): Promise<string> => (await sh(m, BUSY, [], 10_000)).trim();
/** Only when our package is wholly there. */
export const whole = async (m: Machine, name: string): Promise<boolean> =>
	(await sh(m, `dpkg-query -W -f '\${db:Status-Abbrev}' "$1" 2>/dev/null | grep -q '^[ih]i' && echo yes || :`, [name], 10_000)).trim() !== "";
