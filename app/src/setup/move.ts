// SPDX-License-Identifier: 0BSD
// An upgrade: the new Linux takes the files of the user from the disk of the
// old one, which is there to be read (old-disk.ts). The old Linux does not run
// for that, and nothing on its disk changes. What comes along: the homes, the
// containers of the user, and the names of the programs that the user
// installed by hand. What the user deleted of the first files of a home is
// deleted here too.

import { CodedError } from "../../../mem/src/codes.ts";
import type { Machine } from "../../../mem/src/machine.ts";
import { stream } from "./guest.ts";
import { packageName } from "./setup-file.ts";

/** Lines for the page: "@ KIB OF" how far it is, "+ NAME" a program, "! full" no room. The last one is "end". */
const SCRIPT = `set -e
m=/run/old d=/dev/$(ls /sys/block | grep '^[vw]d' | sort | tail -n 1)
mkdir -p $m/disk $m/none $m/root
blockdev --flushbufs $d
mountpoint -q $m/disk || mount -t ext4 -o ro $d $m/disk
for u in $m/disk/distros/*/upper; do :; done
mountpoint -q $m/root || mount -t overlay -o ro,lowerdir=$u:$m/none overlay $m/root
free() { df -Pk /data | awk 'NR == 2 { print $4 }'; }
box=lib/user-containers
all=$(du -skc $m/root/home $m/disk/$box 2>/dev/null | awk 'END { print $1 }') first=$(free)
[ $((all + all / 10 + 65536)) -lt $first ] || { echo "! full"; exit 3; }
echo "@ 0 $all"
{
	cp -a $m/root/home/. /home/ && { [ ! -d $m/disk/$box ] || [ ! -d /data/$box ] || cp -a $m/disk/$box/. /data/$box/; } && echo good >$m/end || echo bad >$m/end
} 2>$m/faults &
while [ ! -s $m/end ]; do sleep 1; echo "@ $((first - $(free))) $all"; done
wait
[ "$(cat $m/end)" = good ] || { tail -n 20 $m/faults; exit 4; }
(cd $u && find home -type c 2>/dev/null) | while IFS= read -r f; do rm -rf "/$f"; done
bare() { sed 's/[:<>=~].*//' | LC_ALL=C sort -u; }
bare </usr/lib/podos/image-packages >$m/image 2>/dev/null || :
cd $m/root
: >$m/auto
if [ -f var/lib/dpkg/status ]; then
	awk '/^Package: /{ p = $2 } /^Status: .* installed$/{ print p }' var/lib/dpkg/status | bare >$m/there
	[ ! -f var/lib/apt/extended_states ] || awk '/^Package: /{ p = $2 } /^Auto-Installed: 1/{ print p }' var/lib/apt/extended_states | bare >$m/auto
elif [ -d var/lib/pacman/local ]; then
	awk '/^%NAME%/{ getline; print }' var/lib/pacman/local/*/desc 2>/dev/null | bare >$m/there
	awk '/^%NAME%/{ getline; p = $0 } /^%REASON%/{ getline; if ($0 == 1) print p }' var/lib/pacman/local/*/desc 2>/dev/null | bare >$m/auto
elif [ -f etc/apk/world ]; then bare <etc/apk/world >$m/there
else : >$m/there; fi
cd /
LC_ALL=C comm -23 $m/there $m/auto | LC_ALL=C comm -23 - $m/image | sed 's/^/+ /'
umount $m/root $m/disk
rm -rf $m
sync
echo end`;

/** Take the files. The result: names of packages. It can run again after a cut. */
export async function takeFiles(m: Machine, on: (part: number) => void, line: (s: string) => void): Promise<string[]> {
	const names: string[] = [];
	let full = false, good = false;
	await m.ask("old-disk", true);
	try {
		const end = await stream(m, { file: "/bin/sh", args: ["-c", SCRIPT], silence: 5 * 60_000 }, (fd, s) => {
			const far = fd === 1 ? /^@ (-?\d+) (\d+)$/.exec(s) : null;
			if (far) on(Math.min(1, Math.max(0, Number(far[1]) / Math.max(1, Number(far[2])))));
			else if (fd === 1 && s.startsWith("+ ") && packageName(s.slice(2))) names.push(s.slice(2));
			else if (fd === 1 && s === "! full") full = true;
			else if (fd === 1 && s === "end") good = true;
			else line(s);
		});
		if (full) throw new CodedError("disk-full", "the new disk has no room for the files of the old one");
		if (!good || end.code !== 0) throw new CodedError("guest-refused", `the files did not come: ${end.silent ? "no word" : `exit ${end.code}`}`);
		return names;
	} finally {
		await m.ask("old-disk", false).catch(() => {});
	}
}
