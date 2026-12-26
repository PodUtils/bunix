// SPDX-License-Identifier: 0BSD
// A cut in an installation or a removal leaves a Linux with apt half done, and
// apt then refuses everything. Releases up to ten could also say "finished"
// and forget a removal that was cut. apt itself still knows: its history has
// the command of this page, what it was to remove, and no end.

import { CodedError } from "../../../mem/src/codes.ts";
import type { Machine } from "../../../mem/src/machine.ts";

/**
 * What a cut removal of this page was to remove and dpkg still has marked for
 * removal. Something that was asked for again since then is not marked.
 */
const LEFT = `left() {
	ls /var/log/apt/history.log* >/dev/null 2>&1 || return 0
	zcat -f /var/log/apt/history.log* | awk 'BEGIN { RS = ""; FS = "\\n" }
	/APT::Status-Fd=3/ && /Commandline:[^\\n]* purge / && !/\\nEnd-Date:/ { for (i = 1; i <= NF; i++) if ($i ~ /^(Purge|Remove): /) {
		s = $i; sub(/^[A-Za-z]+: /, "", s); gsub(/ \\([^)]*\\)/, "", s); n = split(s, a, ", ")
		for (j = 1; j <= n; j++) { sub(/:.*/, "", a[j]); print a[j] } } }' | sort -u >"$1"
	[ ! -s "$1" ] || dpkg-query -W -f '\${db:Status-Abbrev} \${Package}\\n' | awk -v f="$1" 'BEGIN { while ((getline p < f) > 0) cut[p] = 1 }
	$1 ~ /^(r[HUFWti]|p[HUFWtic])/ && ($2 in cut) { print $2 }'
}`;

/**
 * Finish what a cut left. It needs no network. With "1" a change is known to be
 * cut; without it, nothing is done unless a removal of the page is left.
 * The repair of the system itself goes first (guest-repair.service).
 */
export const FINISH = `export LC_ALL=C DEBIAN_FRONTEND=noninteractive
command -v dpkg >/dev/null || exit 0
${LEFT}
t=$(mktemp) && trap 'rm -f "$t"' EXIT
names=$(left "$t")
[ "$1" = 1 ] || [ -n "$names" ] || exit 0
n=0; while pgrep -x 'dpkg|apt|apt-get' >/dev/null && [ $n -lt 120 ]; do sleep 1; n=$((n + 1)); done
[ -z "$(ls /var/lib/dpkg/updates)$(dpkg --audit)" ] || dpkg --force-confold --force-confdef --configure -a >&2 || :
names=$(left "$t")
[ -z "$names" ] || dpkg --purge $names >&2`;

/** Packages that are not whole. "r" or "p" first: a removal is not finished. */
const HALF = `command -v dpkg-query >/dev/null || exit 0
dpkg-query -W -f '\${db:Status-Abbrev} \${Package}\\n' | awk '$1 !~ /^([ih]i|.[nc])/ { print $1, $2 }'`;

const sh = async (m: Machine, script: string, args: string[], timeout: number): Promise<string> => {
	const r = await m.exec({ file: "/bin/sh", args: ["-c", script, "sh", ...args], timeout });
	if (r.exitCode !== 0) throw new CodedError("guest-refused", `the look at the packages ended with ${r.exitCode}: ${r.stderr.slice(-300)}`);
	return r.stdout;
};

/** The result is what dpkg said, for the log of the page. */
export const finish = (m: Machine, cut: boolean): Promise<string> => sh(m, `exec 2>&1\n${FINISH}`, [cut ? "1" : "0"], 300_000);

/** Is there something that a cut removal has left? */
export const leftovers = async (m: Machine): Promise<boolean> => (await sh(m, `export LC_ALL=C\n${LEFT}\nt=$(mktemp) && left "$t"; rm -f "$t"`, [], 60_000)).trim() !== "";

export const unfinished = async (m: Machine): Promise<{ name: string; removal: boolean }[]> =>
	(await sh(m, HALF, [], 60_000)).split("\n").filter(Boolean).map((l) => ({ name: l.split(" ")[1]!, removal: /^[rp]/.test(l) }));
