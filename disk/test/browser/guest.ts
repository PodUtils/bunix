// SPDX-License-Identifier: 0BSD
// The complete path: a Debian guest of unkernel has its data disk (and the
// changes of its root file system) on this disk. It writes files and calls
// sync; somebody kills the browser, at some times during the boot. Then
// e2fsck checks an export of the disk, and a new guest checks each file that
// a completed sync covers. At the end a guest stops cleanly, and one more
// guest must start from that disk. The first of these two is also exported
// while it writes: that image must have each synced file (Linux, with
// e2fsprogs).
//
//   CHROME=... UNKERNEL=/path/to/checkout UNKERNEL_DIST=/path/to/package/dist
//     node disk/test/browser/guest.ts [--kills 5] [--seed N] [--verbose]

import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, truncateSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { random } from "../random.ts";
import { Chrome } from "./chrome.ts";
import type { Task } from "./guest-worker.ts";
import { serve } from "./server.ts";

const { values: v } = parseArgs({ options: { kills: { type: "string", default: "5" }, seed: { type: "string", default: "1" }, verbose: { type: "boolean" } } });
const kills = Number(v.kills), r = random(Number(v.seed)), SIZE = 512 * 1048576;
/** Files that stay at one time. The older ones go away, so that the disk also gets discards. */
const KEEP = 40;

/** Each session checks the files of all completed syncs, the mount, the overlay of the root, and the log of the kernel. */
const check = (synced: number) => `
set -e; n=0; mkdir -p /data/files
grep -q ' /data ext4 rw' /proc/mounts || { echo "no /data:"; cat /proc/mounts; exit 1; }
for i in $(seq ${Math.max(1, synced - KEEP + 1)} ${synced}); do
  seq $i $((i+20000)) | cmp - /data/files/f$i || { echo "file $i is wrong"; exit 1; }; n=$((n+1))
done
[ ${synced} = 0 ] || [ $(cat /etc/podos-test) -ge ${synced} ] || { echo "the root has $(cat /etc/podos-test)"; exit 1; }
! dmesg | grep -iE 'ext4-fs (error|warning)|i/o error|remounting' || exit 1
echo ok $n`;
const WRITE = `set -e; seq $1 $(($1+20000)) > /data/files/f$1; echo $1 > /etc/podos-test; rm -f /data/files/f$(($1-${KEEP + 4})); sync`;
const LAST = "set -e; cp -r /usr/share /data/copy; sync; rm -r /data/copy; cat /proc/mounts | grep wdb; echo done";

const root = mkdtempSync(join(tmpdir(), "web-disk-guest-")), profile = join(root, "profile"), image = join(root, "image");
const sh = (...a: string[]) => spawnSync(a[0]!, a.slice(1), { encoding: "utf8" });
/** After a crash the journal and the list of orphans are normal work, as at a mount. All else is damage. */
const NORMAL = /recovering journal|orphan|count wrong|^\s*$|files? \(.*blocks$|clean|Pass \d|^e2fsck |FILE SYSTEM WAS MODIFIED/i;

function fsck(stopped: boolean): string {
	const state = /Filesystem features:.*/.exec(sh("dumpe2fs", "-h", image).stdout)?.[0] ?? "no ext4";
	if (state === "no ext4") return "the export has no ext4";
	const p = sh("e2fsck", "-fp", image), odd = `${p.stdout}${p.stderr}`.split("\n").filter((l) => !NORMAL.test(l));
	if (p.status! > 1 || odd.length) return `e2fsck -fp: ${p.status} ${odd.join("; ")}`;
	const n = sh("e2fsck", "-fn", image);
	if (n.status) return `e2fsck -fn after the journal: ${n.status} ${n.stdout}`;
	if (state.includes("needs_recovery")) recovered++;
	else if (!stopped) clean++;
	return "";
}

/** The files of all syncs before the export must be in its image. */
function liveFiles(): string {
	for (let i = Math.max(1, synced - KEEP + 1); i <= synced; i++) {
		const got = sh("debugfs", "-R", `cat /files/f${i}`, image).stdout, want = Array.from({ length: 20001 }, (_, k) => `${i + k}\n`).join("");
		if (got !== want) return `the export of a running guest has a wrong file ${i} (${got.length} bytes)`;
		liveChecked++;
	}
	return "";
}

let on: (path: string, body: Buffer, at: number) => unknown = () => null;
const { server, origin } = await serve((path, q, body) => on(path, body, Number(q.get("at"))));
let synced = 0, checked = 0, failed = "", log = "", info: unknown = null, recovered = 0, clean = 0, boots = 0, early = 0, afterStop = "", liveChecked = 0, liveBytes = 0;
const t = performance.now(), ready: number[] = [], bootMs: number[] = [];

// Sessions: `kills` that a kill ends, one that stops cleanly, and one more that also stops cleanly.
for (let k = 0; k < kills + 2 && !failed; k++) {
	const stop = k >= kills, during = !stop && k > 0 && r() < 0.25, begin = performance.now();
	let b: Chrome, booted = 0, fd = -1;
	log = "";
	await new Promise<void>((done) => {
		const late = setTimeout(() => { failed ||= `session ${k}: no result in 100 s`; done(); }, 100000);
		const end = (why = "") => {
			if (why) failed ||= `session ${k}: ${why}`;
			clearTimeout(late);
			done();
		};
		on = (path, body, at) => {
			const text = () => body.toString();
			if (path === "task") {
				rmSync(image, { force: true });
				closeSync(fd = openSync(image, "w"));
				truncateSync(image, SIZE);
				if (k === 0) {
					const m = sh("mkfs.ext4", "-q", "-F", "-L", "kwdata", image);
					if (m.status) end(m.stderr);
				}
				fd = openSync(image, "r+");
				return { size: SIZE, make: k === 0, check: check(synced), first: stop ? 0 : synced + 1, write: WRITE, last: LAST, live: k === kills } satisfies Task;
			}
			if (path === "new") return readFileSync(image);
			if (path === "image") writeSync(fd, body, 0, body.length, at);
			else if (path === "sent") {
				closeSync(fd);
				const why = fsck(k > kills);
				if (k > kills) afterStop = why || "clean";
				if (why) end(why);
			} else if (path === "live") {
				rmSync(image, { force: true });
				closeSync(openSync(image, "w"));
				truncateSync(image, SIZE);
				fd = openSync(image, "r+");
			} else if (path === "livesent") {
				closeSync(fd);
				liveBytes = Number(text());
				const why = liveBytes ? fsck(true) || liveFiles() : "the guest wrote nothing during the export";
				if (why) end(`export of a running guest: ${why}`);
			} else if (path === "boot") {
				booted = performance.now();
				boots++;
				if (during) setTimeout(() => { early++; end(); }, r() * 2500);
			} else if (path === "console") log = (log + text()).slice(-6000);
			else if (path === "error") end(text());
			else if (path === "checked") {
				const n = Number(/ok (\d+)\s*$/.exec(text())?.[1] ?? -1);
				ready.push(performance.now() - begin);
				bootMs.push(performance.now() - booted);
				if (n !== Math.min(KEEP, synced)) end(`${text()}: not ${Math.min(KEEP, synced)} files`);
				checked += n;
				// The guest writes now. The kill comes at a random time.
				if (!stop && !during) setTimeout(end, 500 + r() * 6000);
			} else if (path === "synced") synced = Number(text());
			else if (path === "last" && !text().trim().endsWith("done")) end(text());
			else if (path === "end") {
				info = JSON.parse(text());
				end();
			}
			return null;
		};
		b = new Chrome(profile, `${origin}/page?worker=test/browser/guest-worker.ts`);
	});
	await b!.kill();
	on = () => null;
	if (v.verbose || failed) console.log(`--- console of session ${k}\n${log}`);
}
server.close();
server.closeAllConnections();
rmSync(root, { recursive: true, force: true, maxRetries: 5 });
if (failed) console.log(`FAILED ${failed}`);
const median = (a: number[]) => Math.round(a.sort((x, y) => x - y)[a.length >> 1] ?? 0);
console.log(JSON.stringify({ kills, duringBoot: early, boots, synced, checked, journalReplays: recovered, noReplay: clean, afterStop, liveChecked, liveBytes, failed: failed ? 1 : 0, readyMs: median(ready), bootMs: median(bootMs), seconds: Math.round((performance.now() - t) / 1000) }), JSON.stringify(info));
process.exitCode = failed ? 1 : 0;
