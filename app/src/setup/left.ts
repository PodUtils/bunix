// SPDX-License-Identifier: 0BSD
// What a cut removal leaves in a Linux with apt, and whether the package
// manager is whole. Releases up to ten, and the first builds after them, could
// say "finished" and forget a removal that was cut. apt itself still knows: its
// history has the command of this page, what it was to remove, and no end.

import { CodedError } from "../../../mem/src/codes.ts";
import type { Machine } from "../../../mem/src/machine.ts";

/** The removals that are settled: finished, or the user keeps what is left. */
const DONE = "/var/lib/bunix/removals-done";

/** The blocks of apt's history that are a removal of this page without an end. */
const CUT = `/APT::Status-Fd=3/ && /Commandline:[^\\n]* purge / && !/\\nEnd-Date:/`;

/**
 * The packages that a cut removal of this page was to remove and that are
 * still there. Not: those of the image, those that something else needs, and
 * those that were installed again later.
 */
export const LEFT = `export LC_ALL=C
command -v dpkg-query >/dev/null && ls /var/log/apt/history.log* >/dev/null 2>&1 || exit 0
t=$(mktemp -d) && trap 'rm -rf "$t"' EXIT
cat ${DONE} >$t/done 2>/dev/null || :
zcat -f $(ls -r /var/log/apt/history.log*) | awk -v done=$t/done 'BEGIN { RS = ""; FS = "\\n"; while ((getline l < done) > 0) old[l] = 1 }
function names(s, a, n, j) { gsub(/ \\([^)]*\\)/, "", s); sub(/^[A-Za-z]+: /, "", s); n = split(s, a, ", "); for (j = 1; j <= n; j++) { sub(/:.*/, "", a[j]); list[j] = a[j] }; return n }
{ start = ""; for (i = 1; i <= NF; i++) if ($i ~ /^Start-Date:/) start = $i
for (i = 1; i <= NF; i++) if ($i ~ /^Install: /) { n = names($i); for (j = 1; j <= n; j++) delete left[list[j]] } }
${CUT} && !(start in old) { for (i = 1; i <= NF; i++) if ($i ~ /^(Purge|Remove): /) { n = names($i); for (j = 1; j <= n; j++) left[list[j]] = 1 } }
END { for (p in left) print p }' | sort >$t/left
[ -s $t/left ] || exit 0
[ ! -s /usr/lib/podos/image-packages ] || { sed 's/:.*//' /usr/lib/podos/image-packages | sort -u | comm -13 - $t/left >$t/x; mv $t/x $t/left; }
dpkg-query -W -f '\${db:Status-Abbrev}|\${Package}|\${Pre-Depends}, \${Depends}|\${Provides}\\n' | awk -F'|' -v left=$t/left 'BEGIN { while ((getline p < left) > 0) want[p] = 1 }
function words(s, a, n, i) { gsub(/\\([^)]*\\)/, "", s); n = split(s, a, /[,| ]+/); for (i = 1; i <= n; i++) sub(/:.*/, "", a[i]); for (i in out) delete out[i]; for (i = 1; i <= n; i++) if (a[i] != "") out[a[i]] = 1 }
substr($1, 2, 1) !~ /[nc]/ { there[$2] = 1; deps[$2] = $3; gives[$2] = $4; if ($1 ~ /^[ih]i/) whole[$2] = 1 }
END { for (p in want) if (!(p in there)) delete want[p]
  for (p in there) if (!(p in want) && (p in whole)) { words(deps[p]); for (w in out) need[w] = 1 }
  do { more = 0; for (p in want) { keep = p in need; words(gives[p]); for (w in out) if (w in need) keep = 1
    if (keep) { delete want[p]; words(deps[p]); for (w in out) need[w] = 1; more = 1 } } } while (more)
  for (p in want) print p }' | sort`;

/** The removals that have no end are settled from now on. */
const SETTLE = `export LC_ALL=C
ls /var/log/apt/history.log* >/dev/null 2>&1 || exit 0
mkdir -p /var/lib/bunix
zcat -f /var/log/apt/history.log* | awk 'BEGIN { RS = ""; FS = "\\n" } ${CUT} { for (i = 1; i <= NF; i++) if ($i ~ /^Start-Date:/) print $i }' | cat - ${DONE} 2>/dev/null | sort -u >${DONE}.new
mv ${DONE}.new ${DONE}
# A removal of the desktop that is over has no more use for its lists.
case $(dpkg-query -W -f '\${db:Status-Abbrev}' bunix-desktop 2>/dev/null) in [ih]?*) ;; *)
	[ ! -s /var/lib/bunix/desktop-keep ] || xargs apt-mark auto </var/lib/bunix/desktop-keep >/dev/null
	rm -f /var/lib/bunix/desktop-keep /var/lib/bunix/desktop-brought ;;
esac
sync`;

/** Packages that are not whole: "STATE NAME". "r" or "p" first: a removal is not finished. */
const HALF = `command -v dpkg-query >/dev/null || exit 0
dpkg-query -W -f '\${db:Status-Abbrev} \${Package}\\n' | awk '$1 !~ /^([ih]i|.[nc])/ { print $1, $2 }'`;

/** Who holds the lock of the package manager. Empty: nobody. */
const BUSY = `f=/var/lib/dpkg/lock-frontend
[ -e $f ] || exit 0
p=$(awk -v i=":$(stat -c %i $f)" '$6 ~ i "$" { print $5; exit }' /proc/locks)
[ -z "$p" ] || cat /proc/$p/comm`;

const lines = async (m: Machine, script: string, timeout = 120_000): Promise<string[]> => {
	const r = await m.exec({ file: "/bin/sh", args: ["-c", script], timeout });
	if (r.exitCode !== 0) throw new CodedError("guest-silent", `the look at the packages ended with ${r.exitCode}: ${r.stderr.slice(-300)}`);
	return r.stdout.split("\n").filter(Boolean);
};

export const leftovers = (m: Machine): Promise<string[]> => lines(m, LEFT);
export const settle = async (m: Machine): Promise<void> => void await lines(m, SETTLE);
export const busy = async (m: Machine): Promise<string> => (await lines(m, BUSY, 10_000))[0] ?? "";
export const unfinished = async (m: Machine): Promise<{ name: string; removal: boolean }[]> =>
	(await lines(m, HALF, 60_000)).map((l) => ({ name: l.split(" ")[1]!, removal: /^[rp]/.test(l) }));
/** Only when our package is wholly there. */
export const whole = async (m: Machine, name: string): Promise<boolean> =>
	(await lines(m, `dpkg-query -W -f '\${db:Status-Abbrev}' ${name} 2>/dev/null | grep -q '^[ih]i' && echo yes || :`, 10_000)).length > 0;
