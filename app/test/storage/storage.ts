// SPDX-License-Identifier: 0BSD
// The storage choices with a real Linux, in a real browser: the limit of the
// drive, folders of the PC, and the copy in a folder.
//
//   node app/test/storage/storage.ts [CASE...]

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, statfsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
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
		let open = 0;
		const t1 = Date.now();
		// On a PC that is busy the message to Linux takes some seconds.
		while (Date.now() - t1 < 20_000 && open < 20 * 1024 * MiB) open = Number(await t.must("df -B1 --output=avail / | tail -1; sleep 0.3"));
		say(`no limit: ${(open / MiB).toFixed(0)} MiB free after ${Date.now() - t1} ms`);
		assert.ok(open > 20 * 1024 * MiB, String(open));
	},
	/** A database syncs each change until the limit. In a window that is minimized: the timers of a page are slow then. */
	async database({ t, b, say }) {
		const u = await use(t);
		await limit(t, Math.ceil((u.drive.imageAll! + u.drive.memoryAll!) / MiB) + 700);
		const c = await b.ctx.newCDPSession(t.p), { windowId } = await c.send("Browser.getWindowForTarget") as { windowId: number };
		await c.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "minimized" } });
		await sleep(1000);
		say(`the page is ${await page(t, "document.visibilityState")}`);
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
		say(`sqlite: ${r.stdout.trim().split("\n").join(" | ")}`);
		if (/not found/.test(r.stdout + r.stderr)) return say("no python3 or no sqlite in the image");
		assert.match(r.stdout, /disk is full[^]*rows True ok/);
		assert.equal(await t.must("cat /sys/fs/ext4/*/errors_count | sort -u"), "0");
	},
	/** Real packages from the internet: with little memory, and into the limit. Then the limit goes up, and dpkg goes on. */
	async apt({ t, say }) {
		const port = 19_800 + Math.floor(Math.random() * 1000), wisp = spawn(process.execPath, [join(import.meta.dirname, "../../../net/bench/hosts.ts"), "whole", String(port)], { stdio: ["pipe", "ignore", "inherit"] });
		try {
			await sleep(1000);
			await page(t, `globalThis.old = bunix.session.machine, bunix.session.restart(256)`);
			await t.p.waitForFunction("bunix.session.machine && bunix.session.machine !== old && bunix.session.state === 'running'", null, { timeout: 60_000 });
			await page(t, `bunix.session.setRelay(["ws://127.0.0.1:${port}/"])`);
			const run = async (what: string, cmd: string, ms = 200_000) => {
				const t0 = Date.now(), r = await t.sh(cmd, "root", ms), out = `${r.stdout}${r.stderr}`.trim();
				say(`${what} (${Date.now() - t0} ms, exit ${r.exitCode}): ${out.split("\n").slice(-3).join(" | ").slice(0, 330)}`);
				return { out, code: r.exitCode };
			};
			assert.equal((await run("apt update, 256 MB", "apt-get update 2>&1 | tail -1; du -sm /var/lib/apt/lists | cut -f1; free -m | sed -n 2,3p; exit ${PIPESTATUS[0]}")).code, 0);
			assert.equal((await run("apt install, 256 MB", "DEBIAN_FRONTEND=noninteractive apt-get install -y sqlite3 jq 2>&1 | tail -2; jq --version; systemctl is-system-running")).code, 0);
			const u = await use(t);
			await limit(t, Math.ceil((u.drive.imageAll! + u.drive.memoryAll! + u.drive.changes!) / MiB) + 420);
			await sleep(2000);
			await run("free at the limit", "df -m --output=avail / | tail -1");
			const big = "DEBIAN_FRONTEND=noninteractive apt-get install -y -o APT::Sandbox::User=root gcc g++ clang";
			const full = await run("apt install at the limit", `${big} 2>&1 | grep -i 'space\\|error' | sort | uniq -c | head -5; exit \${PIPESTATUS[0]}`);
			assert.notEqual(full.code, 0);
			assert.match(full.out, /space/i);
			await run("journald", "for i in $(seq 200); do logger -p user.info \"line $i $(head -c 600 /dev/urandom | base64 -w0)\"; done; journalctl --sync; systemctl is-active systemd-journald; systemctl is-system-running");
			assert.equal(await t.must("cat /sys/fs/ext4/*/errors_count | sort -u; grep -c ' /data ext4 rw' /proc/mounts"), "0\n1");
			await limit(t, null);
			await sleep(2000);
			// No restart: the same system goes on.
			// What Debian tells a user to do after an install that was cut off.
			await run("after the limit went up", "DEBIAN_FRONTEND=noninteractive apt-get --fix-broken install -y 2>&1 | tail -2; exit ${PIPESTATUS[0]}");
			assert.equal((await run("the same install again", `${big} 2>&1 | tail -1; exit \${PIPESTATUS[0]}`)).code, 0);
			assert.equal(await t.must("dpkg --configure -a; dpkg --audit | wc -l"), "0");
			assert.equal(await t.must("echo 'int main(){return 42;}' > /tmp/a.c && gcc /tmp/a.c -o /tmp/a; /tmp/a; echo $?"), "42");
		} finally {
			wisp.kill();
		}
	},
	/** The dialog as a user sees it: wrong numbers, then a limit, less memory and a larger disk. */
	async dialog({ t, say, dir }) {
		const text = (id: string) => page<string>(t, `document.getElementById("${id}").innerText`), shot = (n: string) => t.p.screenshot({ path: `${dir}-${n}.png` });
		const open = async () => {
			await t.p.click("#m-more");
			await t.p.click("[data-do=memory]");
			await t.p.waitForFunction("document.getElementById('d-storage').open", null, { timeout: 10_000 });
		};
		await open();
		await shot("storage");
		say(`${await text("st-pc")} | ${await text("st-advice")} | ${(await text("st-parts")).split("\n").join(" ")} | ${await text("st-sum")} | ${await text("st-least")}`);
		assert.equal(await text("st-ok"), "Use it");
		for (const [id, bad, good, want] of [["st-drive", "0.5", "20", /from [\d.]+ to 256/], ["st-disk", "3", "64", /can only grow/]] as const) {
			await t.p.fill(`#${id}`, bad);
			await t.p.click("#st-ok");
			assert.match(await text("st-bad"), want);
			assert.equal(await page(t, "document.getElementById('d-storage').open"), true, "nothing is used after a wrong number");
			await t.p.fill(`#${id}`, good);
		}
		await t.p.selectOption("#st-memory", "other");
		await t.p.fill("#st-memory-own", "100");
		assert.match(await text("st-advice"), /from 256 to 3584/);
		await t.p.fill("#st-memory-own", "300");
		assert.equal(await text("st-ok"), "Use it and restart Linux");
		await t.must("echo kept > /home/user/kept; sync");
		await page(t, "globalThis.old = bunix.session.machine");
		await t.p.click("#st-ok");
		await t.p.waitForFunction("bunix.session.machine && bunix.session.machine !== old && bunix.session.state === 'running'", null, { timeout: 60_000 });
		const got = await t.must("grep MemTotal /proc/meminfo; df -BG --output=size / | tail -1; cat /home/user/kept; cat /sys/fs/ext4/*/errors_count | sort -u");
		say(`after it: ${got.split("\n").map((l) => l.replace(/\s+/g, " ")).join(" | ")}; record ${JSON.stringify(await page(t, "({ m: bunix.session.record.memoryMiB, s: bunix.session.record.storage })"))}`);
		const [mem, size, kept, errors] = got.split("\n").map((l) => l.trim());
		assert.ok(Number(mem!.replace(/\D/g, "")) < 304 * 1024 && Number(mem!.replace(/\D/g, "")) > 250 * 1024, mem);
		assert.ok(parseInt(size!) >= 61 && parseInt(size!) <= 64, `Linux sees ${size}`);
		assert.deepEqual([kept, errors], ["kept", "0"]);
		// The first item of "More" opens it again, with the numbers of now.
		await open();
		assert.deepEqual([await page(t, "document.getElementById('st-drive').value"), await page(t, "document.getElementById('st-disk').value"), await page(t, "document.getElementById('st-most').checked")], ["20", "64", true]);
		await t.p.click("#d-storage button[value=close]");
		await t.p.click("#m-more");
		await t.p.click("[data-do=folders]");
		await shot("folders");
		// With a kernel that says nothing about a save that failed, there are no folders.
		assert.equal(await page(t, "document.getElementById('fo-add').hidden"), false);
		await t.p.click("#d-folders button[value=close]");
		await page(t, "for (const r of [bunix.session.release, bunix.newest]) r.systems.debian.abilities = ['save']");
		await t.p.click("#m-more");
		await t.p.click("[data-do=folders]");
		assert.equal(await page(t, "document.getElementById('fo-add').hidden"), true);
		assert.match(await text("fo-none"), /need a newer Linux kernel.*comes with the next version/);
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

const FOLDER: Record<string, (c: Ctx) => Promise<void>> = {
	/** What programs do in a folder of the PC. */
	async folder(c) {
		const { t, b, pc, say } = c;
		writeFileSync(join(pc, "from the PC.txt"), "hello\n");
		mkdirSync(join(pc, "sub"));
		await add(t, b, pc);
		say(await t.must("mount | grep PC; ls -la /home/user/PC/Work", "user"));
		assert.equal(await t.must("cat '/home/user/PC/Work/from the PC.txt'", "user"), "hello");
		const run = async (what: string, script: string, want: RegExp, user = "user") => {
			const t0 = Date.now(), r = await t.sh(`cd /home/user/PC/Work && { ${script}\n} 2>&1`, user, 120_000), out = `${r.stdout}${r.stderr}`.trim();
			say(`${what} (${Date.now() - t0} ms, exit ${r.exitCode}): ${out.split("\n").slice(-4).join(" | ").slice(0, 300)}`);
			assert.match(`${out}\nexit ${r.exitCode}`, want, what);
			return out;
		};
		await run("cp", "cp /etc/os-release a.txt && cmp /etc/os-release a.txt && cp -a /etc/apt sub/ && diff -r /etc/apt sub/apt && echo same", /same\nexit 0/);
		assert.equal(readFileSync(join(pc, "a.txt"), "utf8").trim(), await t.must("cat /etc/os-release"));
		await run("append and sed", "echo one > b; echo two >> b; sed -i s/one/ONE/ b; cat b; rm b; ls b", /ONE\ntwo\n.*No such file[^]*exit 2/);
		await run("mv", "mkdir d1; echo x > d1/f; mv d1 d2; cat d2/f; mv d2/f g; mv g h; cat h; rmdir d2; ls", /x\nx\n[^]*exit 0/);
		await run("tar", "tar -C /etc -cf t.tar apt systemd/network 2>/dev/null; mkdir x; tar -C x -xf t.tar; echo tar $?; diff -r /etc/apt x/apt && echo same; rm -r x t.tar", /same[^]*exit 0/);
		await run("a large file", "head -c 60000000 /dev/urandom > big; sync; sha256sum big | cut -c1-20; cp big big2; cmp big big2 && echo same; rm big big2", /same\nexit 0/);
		await run("names", "touch 'a:b' 2>&1; mkdir .git; touch ok~; ls -A; rm ok~", /Invalid argument[^]*Permission denied[^]*ok~[^]*exit 0/);
		await run("links and modes", "ln -s a.txt l; ln a.txt l; chmod 600 a.txt; echo chmod $?; stat -c %a a.txt", /not supported[^]*chmod 0\n755\nexit 0/);
		await run("vim", "command -v vim.tiny vi vim nano | head -1; printf 'one\\ntwo\\n' > v.txt; vi -es -u NONE -c 'set backup' -c '%s/one/ONE/' -c 'wq' v.txt < /dev/null; echo vi $?; cat v.txt; ls -A | grep v.txt", /(ONE\ntwo|not found)/);
		await run("git", "command -v git || exit 0; git init r 2>&1; mkdir -p ~/repo && cd ~/repo && git init -q . && git --work-tree=/home/user/PC/Work status --short | head -3", /(denied|ot permitted|exit 0)/);
		await run("many small files", "mkdir many; time (for i in $(seq 300); do echo $i > many/$i; done); ls many | wc -l; rm -r many", /300\n[^]*exit 0/);
		await run("read-only root", "echo r > root-file; stat -c %U root-file; rm root-file", /user\nexit 0/, "root");
		// The PC changes something.
		writeFileSync(join(pc, "a.txt"), "changed on the PC\n");
		await sleep(1200);
		assert.equal(await t.must("cat /home/user/PC/Work/a.txt"), "changed on the PC");
		rmSync(join(pc, "a.txt"));
		await sleep(1200);
		await run("removed on the PC", "ls a.txt", /No such file/);
	},
	/** Another start of the browser, a saved machine, a drive that is away. */
	async "folder-again"(c) {
		await add(c.t, c.b, c.pc);
		await c.t.must("echo before > /home/user/PC/Work/f; cd /home/user/PC/Work; nohup sh -c 'exec 5>>log; while sleep 1; do echo tick >&5; done' > /dev/null 2>&1 &", "user");
		await sleep(3000);
		// The machine is saved with the folder in use, and goes on in another browser process.
		await page(c.t, "bunix.session.sleep().then(() => bunix.session.wake())");
		await sleep(2500);
		const n = readFileSync(join(c.pc, "log"), "utf8").length;
		c.say(`after a save and a wake: ${n / 5} ticks on the PC`);
		assert.ok(n >= 10);
		await page(c.t, "bunix.session.sleep()");
		await c.again();
		const r = await c.t.report();
		c.say(`second visit: ${r.how} ${JSON.stringify(r.why)}, waits: ${await page(c.t, "bunix.storage.waiting.length")}`);
		assert.equal(await c.t.must("cat /home/user/PC/Work/f"), "before");
		await sleep(4000);
		assert.ok(readFileSync(join(c.pc, "log"), "utf8").length > n, "the program goes on");
		// The drive goes away.
		renameSync(c.pc, `${c.pc}-away`);
		await sleep(1500);
		const away = await c.t.sh("ls /home/user/PC/Work; cat /home/user/PC/Work/f; echo x > /home/user/PC/Work/new", "user");
		c.say(`away: ${away.stderr.trim().split("\n").join(" | ")}; the page: ${await c.t.p.textContent("#notice-text")}`);
		assert.doesNotMatch(away.stderr, /No such file/);
		assert.match(away.stderr, /Input\/output error/);
		renameSync(`${c.pc}-away`, c.pc);
		await sleep(1500);
		assert.equal(await c.t.must("cat /home/user/PC/Work/f"), "before");
		// Not by a pattern that also fits this shell.
		assert.equal(await page(c.t, "bunix.storage.dropFolder(bunix.storage.choice.folders[0].id).then(() => 'gone', (e) => e.code)"), "device-busy", "a program uses the folder");
		assert.equal(await c.t.must("cat /home/user/PC/Work/f"), "before", "the folder stays");
		// Its "sleep 1" also uses the folder.
		await c.t.must("pkill -f '[e]xec 5>>log' || true; sleep 1.2");
		await page(c.t, "bunix.storage.dropFolder(bunix.storage.choice.folders[0].id)");
		assert.equal(await c.t.must("mount | grep -c PC/Work || true"), "0");
		assert.ok(existsSync(join(c.pc, "f")));
	},
	/**
	 * `mv` onto the PC, which cannot keep the file: mv must fail, and the
	 * source stays. SMALL_DRIVE is a directory on a drive of some MB
	 * (app/test/storage/small-drive.sh makes one).
	 */
	async "folder-mv"(c) {
		const small = process.env.SMALL_DRIVE, w = "/home/user/PC", bad: string[] = [];
		await add(c.t, c.b, c.pc);
		if (small) await add(c.t, c.b, small);
		const free = () => { const s = statfsSync(small!); return s.bavail * s.bsize; };
		const mv = async (what: string, to: string, bytes: number, cmd: (src: string, dst: string) => string, before = async () => {}) => {
			const src = "/home/user/thesis", name = `${what}-${bytes}`;
			await c.t.must(`rm -f ${src}; head -c ${bytes} /dev/urandom > ${src} && sync`, "user");
			const sum = await c.t.must(`sha256sum < ${src} | cut -c1-16`, "user");
			await before();
			const r = await c.t.sh(cmd(src, `${w}/${to}/${name}`), "user", 100_000), left = await c.t.must(`sha256sum < ${src} 2>/dev/null | cut -c1-16 || true`, "user").catch(() => "gone");
			const ok = r.exitCode !== 0 && left === sum;
			c.say(`${ok ? "right" : "WRONG"}: ${what}, ${bytes} bytes: exit ${r.exitCode}, source ${left === sum ? "is there" : "IS GONE"}; ${r.stderr.trim().split("\n").at(-1)?.slice(0, 150)}`);
			if (!ok) bad.push(`${what} ${bytes}`);
		};
		const move = (s: string, d: string) => `mv ${s} ${d}`;
		for (const bytes of [300_000, 30_000_000]) {
			if (small) {
				await mv("full", "small", bytes, move, async () => { if (free() > 200_000) writeFileSync(join(small, "fill"), Buffer.alloc(free() - 120_000, 1)); });
				await mv("full-cp-rm", "small", bytes, (s, d) => `cp ${s} ${d} && rm ${s}`);
			}
			// The drive goes away while mv runs, and before it.
			await mv("pulled", "Work", bytes, move, async () => { renameSync(c.pc, `${c.pc}-away`); });
			renameSync(`${c.pc}-away`, c.pc);
			await sleep(1200);
			// While it runs: some ms after its start, another time for each size.
			for (const ms of bytes > 1e6 ? [40, 150, 400] : [5, 15, 30]) {
				await mv(`pulled after ${ms} ms`, "Work", bytes, (s, d) => move(s, d.replaceAll(" ", "-")), async () => { setTimeout(() => renameSync(c.pc, `${c.pc}-away`), ms); });
				await sleep(ms);
				renameSync(`${c.pc}-away`, c.pc);
				await sleep(1200);
			}
			// chmod does nothing for a folder of Windows.
			if (process.platform === "win32") continue;
			// The file can be made, but the folder takes no new content.
			await mv("no permission", "Work", bytes, (s, d) => move(s, d.replace(" ", "-")), async () => { chmodSync(c.pc, 0o555); });
			chmodSync(c.pc, 0o755);
			writeFileSync(join(c.pc, `existing-${bytes}`), "the old content\n");
			await sleep(1200);
			await mv("no permission for a file that is there", "Work", bytes, (s) => `cp ${s} ${w}/Work/existing-${bytes} && rm ${s}`, async () => { chmodSync(c.pc, 0o555); });
			chmodSync(c.pc, 0o755);
			if (statSync(join(c.pc, `existing-${bytes}`)).size !== 16) bad.push(`the old file on the PC, ${bytes}`);
		}
		// And where the PC can keep it, mv works and the source is gone.
		await c.t.must(`cd /home/user && head -c 3000000 /dev/urandom > good && cp good /tmp/good && mv good ${w}/Work/good && [ ! -e good ] && cmp /tmp/good ${w}/Work/good`, "user");
		assert.deepEqual(bad, []);
	},
	/** The PC changes files that a saved Linux has open. Linux goes on later, and must not write into the new files. */
	async "folder-changed"(c) {
		await add(c.t, c.b, c.pc);
		for (const n of ["edited", "replaced", "same", "failed"]) writeFileSync(join(c.pc, n), `${n} by Linux\n`);
		// Each has its file open, and writes a line when it gets a signal.
		await c.t.must("cd /home/user/PC/Work; for n in edited replaced same; do nohup sh -c \"exec 5>>$n; trap 'echo more >&5; echo \\$? > /tmp/$n; sync' USR1; echo \\$\\$ > /tmp/$n.pid; while :; do sleep 0.2; done\" > /dev/null 2>&1 & done; sleep 1", "user");
		await page(c.t, "bunix.session.sleep()");
		await c.b.close();
		writeFileSync(join(c.pc, "edited"), "the user worked on this for an hour\n");
		renameSync(join(c.pc, "replaced"), join(c.pc, "older"));
		writeFileSync(join(c.pc, "replaced"), "another file with this name\n");
		await c.again();
		assert.equal((await c.t.report()).how, "resumed");
		await c.t.sh("kill -USR1 $(cat /tmp/*.pid); sleep 1.5; sync", "root");
		await sleep(2600);
		const now = Object.fromEntries(readdirSync(c.pc).map((n) => [n, readFileSync(join(c.pc, n), "utf8")]));
		c.say(`${JSON.stringify(now)}; exit codes of echo: ${await c.t.must("cd /tmp; for n in edited replaced same; do echo $n=$(cat $n); done | xargs")}`);
		assert.equal(now.edited, "the user worked on this for an hour\n");
		assert.equal(now.replaced, "another file with this name\n");
		assert.equal(now.same, "same by Linux\nmore\n");
		assert.equal(now.older, "replaced by Linux\n");
	},
	/** The browser is killed while Linux writes. On the PC each file is the old one or the new one, never a part, and what Linux heard as done is there. */
	async "folder-kill"(c) {
		const sum = (b: Buffer) => createHash("sha256").update(b).digest("hex"), old = randomBytes(30 * MiB);
		writeFileSync(join(c.pc, "big"), old);
		writeFileSync(join(c.pc, "log"), "first\n");
		await add(c.t, c.b, c.pc);
		const seen: string[] = [];
		for (let round = 0; round < 6; round++) {
			if (round) await c.again();
			const w = "/home/user/PC/Work";
			// Done for Linux: closed, or moved over another file, or synced.
			await c.t.must(`cd ${w}; echo r${round} > small; echo r${round} > small.new && mv small.new over; echo line${round} >> log; printf r${round} | dd of=synced conv=fsync status=none`, "user");
			const now = readFileSync(join(c.pc, "big"));
			// A write over a large file, in three ways, that is cut somewhere.
			const how = [`cat /tmp/new > ${w}/big`, `cp /tmp/new ${w}/big.tmp && mv ${w}/big.tmp ${w}/big`, `dd if=/tmp/new of=${w}/big bs=64k conv=notrunc status=none`][round % 3]!;
			const want = await c.t.must("head -c 31000000 /dev/urandom > /tmp/new; sha256sum < /tmp/new | cut -d' ' -f1", "user");
			void c.t.sh(how, "user").catch(() => {});
			await sleep(60 + round * 170);
			c.b.kill("browser");
			await c.b.gone();
			for (const [name, text] of [["small", `r${round}\n`], ["over", `r${round}\n`], ["synced", `r${round}`]] as const) assert.equal(readFileSync(join(c.pc, name), "utf8"), text, `${name} in round ${round}`);
			assert.equal(readFileSync(join(c.pc, "log"), "utf8"), `first\n${Array.from({ length: round + 1 }, (_, i) => `line${i}\n`).join("")}`);
			const big = readFileSync(join(c.pc, "big")), is = sum(big) === sum(now) ? "old" : sum(big) === want ? "new" : "MIXED";
			seen.push(is);
			// notrunc writes a part of the new content over the old one, so a state between them is right there: a prefix of the new one.
			if (is === "MIXED") {
				assert.equal(round % 3, 2, `big is a mix of ${big.length} bytes in round ${round}`);
				assert.ok(big.length >= now.length, "no byte of the old file is lost");
			}
		}
		c.say(`big after each kill: ${seen.join(", ")}; files on the PC: ${readdirSync(c.pc).join(" ")}`);
	},
	/** A copy in a folder, and another browser that opens it. */
	async copy(c) {
		const list = () => readdirSync(join(c.disk, readdirSync(c.disk)[0]!)), sum = (t: Tab) => t.must("cd /home/user; sha256sum big small | sha256sum | cut -c1-16; cat /etc/machine-id", "root", 60_000);
		await c.t.must("head -c 40000000 /dev/urandom > /home/user/big; echo one > /home/user/small; sync", "root");
		await drop(c.b, c.t.p, c.disk);
		await page(c.t, "bunix.offered.copy = true, bunix.storage.setCopy(dropped)");
		const n0 = await wait(c, "done", 0);
		c.say(`first copy: ${(n0.bytes / MiB).toFixed(1)} MiB in ${n0.ms} ms, files: ${list().length}; ${await c.t.p.textContent("#s-copy")}`);
		await c.t.must("echo two > /home/user/small && sync", "root");
		await page(c.t, "bunix.storage.copyNow()");
		const n1 = await state(c), want = await sum(c.t);
		c.say(`after a small change: ${(n1.bytes / 1024).toFixed(0)} KiB in ${n1.ms} ms, files: ${list().length}`);
		assert.ok(n1.bytes < 2 * MiB && n1.saved > n0.saved);
		assert.equal(await page(c.t, "bunix.session.record.storage.copy.saved"), n1.saved);

		// Another folder while a copy runs: the end of the first one says nothing about the second one.
		const second = join(c.disk, "../Second");
		await c.t.must("head -c 30000000 /dev/urandom > /home/user/more; sync", "root");
		await drop(c.b, c.t.p, second);
		await page(c.t, `(async () => { const s = bunix.storage, a = s.copyNow().catch(() => {}); globalThis.seen = []; s.addEventListener("note", (e) => seen.push(e.detail)); await s.setCopy(dropped); await a; })()`);
		const id = await page(c.t, "bunix.session.record.storage.copy.id"), n2 = await wait(c, "done", n1.saved);
		assert.deepEqual(await page(c.t, `seen.filter((n) => n.what === "copy" && n.state !== "works" && n.to !== "${id}").length`), 0);
		c.say(`another folder: ${(n2.bytes / MiB).toFixed(1)} MiB, ${readdirSync(second).length} directory`);
		await page(c.t, "bunix.storage.dropCopy()");
		await c.b.close();

		// Another PC: a new browser that knows nothing, and the first folder.
		const first = c.dir;
		(c as { dir: string }).dir = `${c.dir}-pc2`;
		mkdirSync(c.dir, { recursive: true });
		allow(c.dir, c.s.url.replace(/\/$/, ""), [{ path: c.disk, directory: true }]);
		const open = async () => {
			await drop(c.b, c.t.p, c.disk);
			await page(c.t, "globalThis.showDirectoryPicker = async () => dropped");
			if (await c.t.view() === "front") await c.t.p.click("#open-folder");
			else {
				await c.t.p.click("#m-more");
				await c.t.p.click("[data-do=copy]");
			}
			await c.t.p.waitForFunction("document.getElementById('d-copy').open || !document.getElementById('notice').hidden", null, { timeout: 20_000 });
		}, running = async (old: string) => {
			await c.t.p.waitForFunction(`bunix.session && bunix.session.record.id !== "${old}" && bunix.session.state === "running"`, null, { timeout: 90_000 });
			await c.t.must("echo up");
		};
		try {
			c.b = await Chrome.launch(c.dir);
			c.t = await Tab.open(c.b, c.s);
			await c.t.waitView("front");
			let t0 = Date.now();
			await open();
			c.say(`the question: ${(await page<string>(c.t, "document.getElementById('d-copy').innerText")).split("\n")[2]}`);
			await c.t.p.click("#copy-ok");
			await running("");
			c.say(`another browser: ${Date.now() - t0} ms from the folder to an answer of Linux`);
			assert.equal(await sum(c.t), want);
			await c.t.must("echo three > /home/user/small && sync", "root");

			// This Linux is another one now. Its copy in the same folder needs a yes, and a no changes nothing.
			const before = list().sort(), mine = await page<string>(c.t, "bunix.session.record.id");
			c.say(`directory of the first Linux: ${readdirSync(c.disk)}, id of this one: ${mine.slice(0, 8)}`);
			// The same directory for both, as if the first 8 digits were the same.
			await page(c.t, "bunix.offered.copy = true");
			await drop(c.b, c.t.p, c.disk);
			renameSync(join(c.disk, readdirSync(c.disk).find((n) => n.startsWith("bunix-"))!), join(c.disk, `bunix-${mine.slice(0, 8)}`));
			await page(c.t, "bunix.storage.setCopy(dropped)");
			await c.t.p.waitForFunction("document.getElementById('d-ask').open", null, { timeout: 20_000 });
			await c.t.p.click("#ask-no");
			await sleep(300);
			assert.deepEqual(readdirSync(join(c.disk, `bunix-${mine.slice(0, 8)}`)).sort(), before);
			await page(c.t, "bunix.storage.setCopy(dropped)");
			await c.t.p.waitForFunction("document.getElementById('d-ask').open", null, { timeout: 20_000 });
			await c.t.p.click("#ask-yes");
			await wait(c, "done", 0);
			c.say("a no changed nothing, and after a yes the copy is this one");
			// A state is lost: the one before it opens, and the user hears it.
			await c.t.must("echo four > /home/user/small && sync", "root");
			await page(c.t, "bunix.storage.copyNow()");
			const at = join(c.disk, `bunix-${mine.slice(0, 8)}`), seq = (n: string) => Number(/-(\d+)-[0-9a-f]{8}\.bin$/.exec(n)?.[1] ?? 0), newest = readdirSync(at).filter((n) => n.startsWith("ckpt")).sort((a, b) => seq(b) - seq(a))[0]!;
			writeFileSync(join(at, newest), Buffer.alloc(readFileSync(join(at, newest)).length));
			await open();
			await c.t.p.click("#copy-ok");
			await running(mine);
			const said = await c.t.p.textContent("#notice-text"), small = await c.t.must("cat /home/user/small");
			c.say(`the newest state is damaged: small has "${small}"; ${said}`);
			assert.equal(small, "three");
			assert.match(said ?? "", /newest state of this copy was not complete/);
		} finally {
			await c.b.close();
			rmSync(c.dir, { recursive: true, force: true });
			(c as { dir: string }).dir = first;
		}
	},

};
type CopyNote = { state: string; saved: number; bytes: number; ms: number; error?: { message: string } };
const state = (c: Ctx) => page<CopyNote>(c.t, "bunix.storage.notes.get('copy')");
async function wait(c: Ctx, want: string, after: number): Promise<CopyNote> {
	for (const end = Date.now() + 60_000; Date.now() < end; await sleep(100)) {
		const n = await state(c);
		if (n?.state === "failed" && !(n as { disk?: string }).disk) throw new Error(n.error?.message);
		if (n?.state === want && n.saved > after) return n;
	}
	throw new Error(`the copy is ${JSON.stringify(await state(c))}`);
}
/** Give a folder to Linux, as the dialog does. */
async function add(t: Tab, b: Chrome, path: string): Promise<void> {
	await drop(b, t.p, path);
	await page(t, "bunix.storage.addFolder(dropped, false)");
	for (const end = Date.now() + 30_000; Date.now() < end; await sleep(100)) if (await t.must(`mount | grep -c 'PC/${path.split(/[\\/]/).at(-1)} ' || true`) !== "0") return;
	throw new Error("the folder is not there");
}
Object.assign(CASES, FOLDER);

const names = process.argv.slice(2);
let failed = 0;
for (const [name, run] of Object.entries(CASES)) {
	if (names.length && !names.includes(name)) continue;
	const s = await new TestSite().start(), dir = profile(`storage-${name}`), pc = join(dir, "../", `pc-${name}-${process.pid}`), disk = join(dir, "../", `disk-${name}-${process.pid}`), t0 = Date.now();
	for (const d of [pc, disk]) mkdirSync(join(d, "Work"), { recursive: true });
	mkdirSync(join(disk, "Second"));
	allow(dir, s.url.replace(/\/$/, ""), [join(pc, "Work"), join(disk, "Work"), join(disk, "Second"), ...(process.env.SMALL_DRIVE ? [process.env.SMALL_DRIVE] : [])].map((path) => ({ path, directory: true })));
	const c = { s, dir, pc: join(pc, "Work"), disk: join(disk, "Work"), say: (l: string) => console.log(`  ${name}, ${((Date.now() - t0) / 1000).toFixed(0)} s: ${l}`) } as Ctx;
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
		await c.b.close().catch(() => {});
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
