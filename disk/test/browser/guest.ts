// SPDX-License-Identifier: 0BSD
// The complete path: a Debian guest of unkernel writes files to an ext4 on
// this disk and calls sync, somebody kills the browser, and a new guest
// checks the file system and each file that a completed sync covers. At the
// end one guest stops cleanly, and the next one must find a clean disk.
//
//   CHROME=... UNKERNEL=/path/to/checkout UNKERNEL_DIST=/path/to/package/dist
//     node disk/test/browser/guest.ts [--kills 5] [--seed N]

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { random } from "../random.ts";
import { Chrome } from "./chrome.ts";
import { serve } from "./server.ts";

const { values: v } = parseArgs({ options: { kills: { type: "string", default: "5" }, seed: { type: "string", default: "1" }, verbose: { type: "boolean" } } });
const kills = Number(v.kills), r = random(Number(v.seed));

/** Files that stay at one time; the older ones go away, so that the disk also gets discards. */
const KEEP = 40;
// "@""@" becomes the marker only when the shell runs the line, not in its echo.
const SCRIPT = (first: number, synced: number, stop: boolean) => `
set +m; D=/dev/wdb; M=/mnt; T='@''@'
if [ ${first} = 1 ]; then mkfs.ext4 -q -E nodiscard $D || echo "$T"bad mkfs; fi
e2fsck -fy $D > /tmp/f1 2>&1; e2fsck -fn $D > /tmp/f2 2>&1 || { echo "$T"bad e2fsck; cat /tmp/f1 /tmp/f2; }
mount -o noatime,commit=1,discard $D $M || echo "$T"bad mount
make() { seq $1 $(($1+20000)); }
n=0; i=${Math.max(1, synced - KEEP + 1)}; while [ $i -le ${synced} ]; do make $i | cmp -s - $M/f$i && n=$((n+1)) || echo "$T"bad file $i; i=$((i+1)); done
echo "$T"checked $n
${stop ? `cp -r /usr/lib/python3* /usr/share/perl* $M/ 2>/dev/null; sync; umount $M; echo "$T"stopping; poweroff -f` : `
i=${first}; while :; do make $i > $M/f$i; rm -f $M/f$((i-${KEEP + 4})); sync; echo "$T"synced $i; i=$((i+1)); done`}
`;

let on: (path: string, body: string) => unknown = () => null;
const { server, origin } = await serve((path, _, body) => on(path, body.toString()));
const root = mkdtempSync(join(tmpdir(), "web-disk-guest-")), profile = join(root, "profile");
let first = 1, synced = 0, checked = 0, failed = "", log = "", info: Record<string, number> = {};
const t = performance.now(), times: number[] = [];

for (let k = 0; k <= kills + 1 && !failed; k++) {
	const stop = k >= kills, begin = performance.now();
	let b: Chrome;
	log = "";
	await new Promise<void>((done) => {
		const late = setTimeout(() => { failed ||= `session ${k}: no result in 100 s`; done(); }, 100000);
		const end = () => { clearTimeout(late); done(); };
		on = (path, body) => {
			if (path === "script") return { script: SCRIPT(first, synced, stop), size: 2 * 2 ** 30 };
			if (path === "console") log = (log + body + "\n").slice(-6000);
			else if (path === "error") {
				failed ||= `session ${k}: ${body}`;
				end();
			} else if (path === "end") {
				info = JSON.parse(body).info;
				end();
			} else for (const line of body.split("\n")) {
				const [what, ...rest] = line.slice(2).split(" ");
				if (what === "bad") failed ||= `session ${k}: ${rest.join(" ")}`;
				else if (what === "synced") synced = Number(rest[0]);
				else if (what === "checked") {
					times.push(performance.now() - begin);
					checked += Number(rest[0]);
					if (Number(rest[0]) !== Math.min(KEEP, synced)) failed ||= `session ${k}: ${rest[0]} files, not ${Math.min(KEEP, synced)}`;
					// The guest writes now. The kill comes at a random time.
					if (!stop) setTimeout(end, 500 + r() * 6000);
				}
			}
			return null;
		};
		b = new Chrome(profile, `${origin}/page?worker=test/browser/guest-worker.ts`);
	});
	await b!.kill();
	first = synced + 1;
	if (v.verbose || failed) console.log(log);
}
server.close();
server.closeAllConnections();
rmSync(root, { recursive: true, force: true, maxRetries: 5 });
if (failed) console.log(`FAILED ${failed}`);
console.log(JSON.stringify({ kills, synced, checked, failed: failed ? 1 : 0, readyMs: times.map(Math.round), seconds: Math.round((performance.now() - t) / 1000) }), info);
process.exitCode = failed ? 1 : 0;
