// SPDX-License-Identifier: 0BSD
// Check the guest package database before the page reports completion.
import { CodedError } from "../../../mem/src/codes.ts";
import type { Machine } from "../../../mem/src/machine.ts";

// Read the full query before filtering it. A failed query must reach the page.
const QUERY = `rows=$(dpkg-query -W -f '\${db:Status-Abbrev} \${binary:Package}\\n') || exit 1
[ -n "$rows" ] || exit 1`;

// apt refuses a numbered journal until dpkg finishes the interrupted write.
const CUT = `set -eu
for update in /var/lib/dpkg/updates/[0-9]*; do
  [ -f "$update" ] || exit 0
  export DEBIAN_FRONTEND=noninteractive
  exec dpkg --force-confold --configure -a
done`;

const HALF = `set -eu
if [ ! -d /var/lib/dpkg ] && { command -v apk || command -v pacman; } >/dev/null; then echo checked; exit 0; fi
${QUERY}
printf '%s\\n' "$rows" | awk '$1 !~ /^([ih]i|.[nc])$/ { print $1, $2 }'
echo checked`;

const sh = async (m: Machine, script: string, args: string[], timeout: number): Promise<string> => {
	const r = await m.exec({ file: "/bin/sh", args: ["-c", script, "sh", ...args], timeout });
	if (r.exitCode !== 0) throw new CodedError("guest-refused", `the repair of the packages ended with ${r.exitCode}: ${(r.stderr + r.stdout).slice(-600)}`);
	return r.stdout;
};

export const finish = (m: Machine): Promise<string> => sh(m, CUT, [], 300_000);

export const unfinished = async (m: Machine): Promise<{ name: string; removal: boolean; status: string }[]> => {
	const lines = (await sh(m, HALF, [], 60_000)).trimEnd().split("\n");
	if (lines.pop() !== "checked") throw new CodedError("guest-silent", "Linux did not confirm the package state");
	return lines.map((line) => {
		const [status, name] = line.split(" ");
		if (!name || !status) throw new CodedError("guest-refused", "Linux returned an incomplete package state");
		return { name, removal: /^[rp]/.test(status), status };
	});
};

/** Who holds the lock of the package manager. Empty: nobody. */
const BUSY = `f=/var/lib/dpkg/lock-frontend
[ -e $f ] || exit 0
p=$(awk -v i=":$(stat -c %i $f)" '$6 ~ i "$" { print $5; exit }' /proc/locks)
[ -z "$p" ] || cat /proc/$p/comm`;

export const busy = async (m: Machine): Promise<string> => (await sh(m, BUSY, [], 10_000)).trim();
/** Only when our package is wholly there. */
export const whole = async (m: Machine, name: string): Promise<boolean> =>
	(await sh(m, `dpkg-query -W -f '\${db:Status-Abbrev}' "$1" 2>/dev/null | grep -q '^[ih]i' && echo yes || :`, [name], 10_000)).trim() !== "";
