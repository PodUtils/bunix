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

/** Linux's own repair of the packages is not through in time. */
export class Busy extends Error {}

// After a boot, Linux repairs what a cut left (guest-repair.service, by a
// timer). The page must not run dpkg or apt beside it. The service can also be
// queued behind the network, or its timer not have fired yet.
const SETTLED = `n=0
while :; do
  busy=
  case $(systemctl is-active guest-repair.service 2>/dev/null) in activating|active|reloading) busy=1;; esac
  if systemctl list-jobs --no-legend 2>/dev/null | grep -q ' guest-repair\\.service '; then busy=1; fi
  read -r up rest </proc/uptime
  if [ "\${up%.*}" -lt 10 ] && systemctl is-active -q guest-repair.timer 2>/dev/null; then busy=1; fi
  lock=$(stat -c %i /var/lib/dpkg/lock-frontend 2>/dev/null) && grep -q ":$lock " /proc/locks && busy=1
  [ -n "$busy" ] || { echo free; exit 0; }
  [ $n -lt 180 ] || { echo busy; exit 0; }
  n=$((n+1))
  sleep 1
done`;

/** One command in the guest waits, up to 180 s. False: Linux is still busy. */
export const settled = async (m: Machine): Promise<boolean> => (await sh(m, SETTLED, [], 240_000)).trim() === "free";

export const unfinished = async (m: Machine): Promise<{ name: string; removal: boolean; status: string }[]> => {
	const lines = (await sh(m, HALF, [], 60_000)).trimEnd().split("\n");
	if (lines.pop() !== "checked") throw new CodedError("guest-silent", "Linux did not confirm the package state");
	return lines.map((line) => {
		const [status, name] = line.split(" ");
		if (!name || !status) throw new CodedError("guest-refused", "Linux returned an incomplete package state");
		return { name, removal: /^[rp]/.test(status), status };
	});
};
