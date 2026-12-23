// SPDX-License-Identifier: 0BSD
// The storage choices with a real Linux, in a real browser: the limit of the
// drive, folders of the PC, and the copy in a folder.
//
//   node app/test/storage/storage.ts [CASE...]

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Chrome, profile, PROMPT, sleep, Tab, TestSite } from "../site.ts";
import { allow, drop } from "./user-dir.ts";

const MiB = 1048576;
interface Ctx {
	s: TestSite;
	b: Chrome;
	t: Tab;
	dir: string;
	/** A folder of the "PC". The page may read and write it. */
	pc: string;
	disk: string;
	/** Start the browser again with the same profile. */
	again(): Promise<void>;
	say(line: string): void;
}

/** Call something of the page (globalThis.bunix). */
const page = <T>(t: Tab, js: string): Promise<T> => t.p.evaluate(js);
const use = (t: Tab) => page<{ drive: Record<string, number>; live: number; diskGiB: number }>(t, "bunix.storage.use()");
/** Files of the disk of the machine in the storage of the browser. */
const diskBytes = (t: Tab) => page<number>(t, "bunix.storage.use().then((u) => u.drive.changes)");
const limit = (t: Tab, mib: number | null) => page(t, `bunix.storage.setLimit(${mib})`);

const CASES: Record<string, (c: Ctx) => Promise<void>> = {
	/** A program that fills the disk at full speed gets "no space left", and nothing breaks. */
	async limit({ t, say }) {
		const u = await use(t), all = u.drive.imageAll! + u.drive.memoryAll!, most = Math.ceil(all / MiB) + 900;
		await limit(t, most);
		await sleep(1500);
		const df = await t.must("df -B1 --output=avail / | tail -1");
		say(`limit ${most} MiB, of them 900 MiB for changes: Linux sees ${(Number(df) / MiB).toFixed(0)} MiB free, ${(u.drive.changes! / MiB).toFixed(0)} MiB of files`);
		assert.ok(Number(df) < 900 * MiB && Number(df) > 300 * MiB, df);
		let top = 0;
		const watch = setInterval(() => void diskBytes(t).then((n) => { top = Math.max(top, n); }, () => {}), 200);
		const t0 = Date.now(), dd = await t.sh("dd if=/dev/urandom of=/home/user/big bs=1M 2>&1; sync; echo end", "user", 280_000);
		say(`dd of random data: ${dd.stdout.trim().split("\n").join(" | ")} in ${Date.now() - t0} ms`);
		assert.match(dd.stdout, /No space left on device/);
		// Again and again, as root, and small files.
		const small = await t.sh("i=0; while echo $i > /root/s$i; do i=$((i+1)); [ $i -lt 20000 ] || break; done 2>&1 | tail -1; ls /root | grep -c ^s; sync; echo synced", "root", 200_000);
		say(`small files as root: ${small.stdout.trim().split("\n").join(" | ")}`);
		clearInterval(watch);
		say(`the files of the disk had at most ${(top / MiB).toFixed(0)} MiB of 900`);
		assert.ok(top <= 900 * MiB, String(top));
		const health = await t.must("grep ' / \\| /data ' /proc/mounts; cat /sys/fs/ext4/*/errors_count; systemctl is-system-running; dmesg | grep -ci 'error\\|hung\\|blocked for' || true");
		say(`health: ${health.split("\n").join(" | ")}`);
		assert.doesNotMatch(health, /\bro,/);
		assert.match(await t.p.textContent("#notice-text") ?? "", /limit/);
		// Files go: there is space again. Then the limit goes up, without a restart.
		await t.must("rm -f /root/s* /home/user/big; sync", "root", 120_000);
		await sleep(4000);
		const back = Number(await t.must("df -B1 --output=avail / | tail -1"));
		say(`after rm: ${(back / MiB).toFixed(0)} MiB free`);
		assert.ok(back > Number(df) * 0.8, String(back));
		await limit(t, most + 2048);
		await sleep(2000);
		const more = Number(await t.must("df -B1 --output=avail / | tail -1"));
		say(`limit 2 GiB higher: ${(more / MiB).toFixed(0)} MiB free`);
		assert.ok(more > back + 1500 * MiB);
		await limit(t, null);
		await sleep(2000);
		assert.ok(Number(await t.must("df -B1 --output=avail / | tail -1")) > 20 * 1024 * MiB);
	},
	/** The tab is hidden, and a database syncs at the limit. */
	async hidden({ t, b, say }) {
		const u = await use(t);
		await limit(t, Math.ceil((u.drive.imageAll! + u.drive.memoryAll!) / MiB) + 700);
		const other = await b.ctx.newPage();
		await other.bringToFront();
		assert.equal(await page(t, "document.visibilityState"), "hidden");
		const r = await t.sh(`python3 - <<'P' 2>&1
import sqlite3, os
d = sqlite3.connect('/home/user/t.db'); d.execute('create table t(i integer primary key, b blob)'); d.commit()
n = 0
try:
    while True:
        d.execute('insert into t(b) values (?)', (os.urandom(400000),)); d.commit(); n += 1
except sqlite3.OperationalError as e: print('stopped after', n, e)
d.close(); d = sqlite3.connect('/home/user/t.db'); print('rows', d.execute('select count(*) from t').fetchone()[0] >= n, d.execute('pragma integrity_check').fetchone()[0])
P`, "user", 280_000);
		say(`sqlite in a hidden tab: ${r.stdout.trim().split("\n").join(" | ")}`);
		if (/not found/.test(r.stdout + r.stderr)) return say("no python3 or no sqlite in the image");
		assert.match(r.stdout, /disk is full[^]*rows True ok/);
		assert.equal(await t.must("cat /sys/fs/ext4/*/errors_count | sort -u"), "0");
		await other.close();
	},
	/** The limit stays after a restart of the page, and is there before the first program. */
	async stays(c) {
		const u = await use(c.t), most = Math.ceil((u.drive.imageAll! + u.drive.memoryAll!) / MiB) + 800;
		await limit(c.t, most);
		await c.t.must("sync");
		await c.again();
		assert.equal(await page(c.t, "bunix.session.record.storage.driveMiB"), most);
		const line = await c.t.must("cat /proc/cmdline; df -B1 --output=avail / | tail -1");
		c.say(line.split("\n").join(" | "));
		assert.match(line, /bunix\.free=\d+/);
		assert.ok(Number(line.split("\n").at(-1)) < 800 * MiB);
	},
};

const names = process.argv.slice(2);
let failed = 0;
for (const [name, run] of Object.entries(CASES)) {
	if (names.length && !names.includes(name)) continue;
	const s = await new TestSite().start(), dir = profile(`storage-${name}`), pc = join(dir, "../", `pc-${name}-${process.pid}`), disk = join(dir, "../", `disk-${name}-${process.pid}`), t0 = Date.now();
	for (const d of [pc, disk]) mkdirSync(join(d, "Work"), { recursive: true });
	allow(dir, s.url.replace(/\/$/, ""), [pc, disk].map((d) => ({ path: join(d, "Work"), directory: true })));
	const c = { s, dir, pc: join(pc, "Work"), disk: join(disk, "Work"), say: (l: string) => console.log(`  ${name}: ${l}`) } as Ctx;
	const open = async (first: boolean) => {
		c.b = await Chrome.launch(dir);
		c.t = await Tab.open(c.b, s);
		if (first) {
			await c.t.waitView("front");
			await c.t.p.click("#start");
		}
		await c.t.waitRunning();
		await c.t.waitText(PROMPT);
	};
	c.again = async () => {
		await c.b.close();
		await open(false);
	};
	try {
		await open(true);
		await run(c);
		console.log(`ok: ${name} (${Math.round((Date.now() - t0) / 1000)} s)`);
	} catch (e) {
		failed++;
		console.log(`FAILED: ${name}: ${(e as Error).stack}`);
		console.log(await c.t?.report().then((r) => r.log.slice(-25).join("\n"), String), c.b?.console.slice(-10).join("\n"));
		await c.t?.p.screenshot({ path: `${dir}.png` }).catch(() => {});
	} finally {
		await c.b?.close();
		await s.stop();
		for (const d of [dir, pc, disk]) rmSync(d, { recursive: true, force: true });
	}
}
process.exitCode = failed ? 1 : 0;
void [drop, existsSync, readdirSync, readFileSync, renameSync, writeFileSync];
