// SPDX-License-Identifier: 0BSD
// A machine that runs from a file of the user, in a real browser with a real
// file. The page gets the handle from a dropped folder, because a headless
// browser has no picker; all other steps go through the dialogs.
//
//   node app/test/storage/in-place.ts [MIB [measure]]     MIB of data in the machine

import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Chrome, profile, PROMPT, sleep, Tab, TestSite } from "../site.ts";
import { readEnvelope } from "../../src/envelope.ts";
import { allow, drop } from "./user-dir.ts";

const MiB = 1048576, data = Number(process.argv[2] ?? 60), say = (l: string) => console.log(`  ${l}`);
const s = await new TestSite().start(), dir = profile("in-place"), drive = `${dir}-drive/Work`, file = join(drive, "linux.bunix");
mkdirSync(drive, { recursive: true });
allow(dir, s.url.replace(/\/$/, ""), [{ path: drive, directory: true }]);
let b!: Chrome, t!: Tab;
const page = <T>(js: string): Promise<T> => t.p.evaluate(js), text = (id: string) => page<string>(`document.getElementById("${id}").hidden ? "" : document.getElementById("${id}").innerText`);
const start = async () => {
	b = await Chrome.launch(dir);
	t = await Tab.open(b, s);
};
const until = async (fn: () => Promise<unknown>, what: string, ms = 60_000) => {
	for (const end = Date.now() + ms; !(await fn().catch(() => false)); await sleep(50)) if (Date.now() > end) throw new Error(`waited for: ${what}`);
};
/** Another machine than the one of now runs. */
const other = async (before: string) => {
	await until(() => page(`bunix.session?.record.id !== "${before}" && bunix.session?.state === "running"`), "the machine from the file", 120_000);
	await until(() => t.must("echo up"), "an answer of Linux");
};
const pick = async (name: string) => {
	await drop(b, t.p, drive);
	await page("bunix.offered.place = true");
	await page(`dropped.getFileHandle("${name}").then((h) => { globalThis.showOpenFilePicker = async () => [h]; })`);
};
const sum = () => t.must("cd /home/user && sha256sum big small new 2>/dev/null | sha256sum | cut -c1-16; cat /sys/fs/ext4/*/errors_count | sort -u", "root", 170_000);
const changes = () => page<number>("bunix.storage.use().then((u) => u.drive.changes)");

try {
	await start();
	await t.waitView("front");
	await t.p.click("#start");
	await t.waitRunning();
	await t.waitText(PROMPT);
	await t.must(`cd /home/user && head -c ${data * MiB} /dev/urandom > big && echo one > small && sync`, "root", 200_000);
	const want = await sum();
	await drop(b, t.p, drive);
	let t0 = Date.now();
	await page(`dropped.getFileHandle("linux.bunix", { create: true }).then((to) => bunix.session.saveTo({ to, about: bunix.storage.about(bunix.session.record, bunix.session.release), whole: false }))`);
	say(`saved ${(statSync(file).size / MiB).toFixed(0)} MiB in ${Date.now() - t0} ms`);
	const id = await page<string>("bunix.session.record.id");

	for (const how of ["copy", "place"]) {
		const before = await page<string>("bunix.session.record.id");
		await pick("linux.bunix");
		await t.p.click("#m-more");
		await t.p.click("[data-do=open]");
		await until(() => page("document.getElementById('d-open').open"), "the question");
		await t.p.click(`#open-${how}`);
		t0 = Date.now();
		await t.p.click("#open-ok");
		await other(before);
		const up = Date.now() - t0, used = await changes(), start = await page<number>("bunix.session.readyMs");
		const t1 = Date.now();
		await t.must("cat /home/user/big > /dev/null", "root", 170_000);
		const first = Date.now() - t1;
		assert.equal(await sum(), want, how);
		say(`${how}: ${up} ms from the click to an answer of Linux, of them ${Math.round(start)} ms for the start; ${(used / MiB).toFixed(0)} MiB in the browser; first read of ${data} MiB: ${first} ms (${(data * 1000 / first).toFixed(0)} MiB/s)`);
	}
	assert.notEqual(await page("bunix.session.record.id"), id);
	// Only the numbers: a large machine needs much space for the rest.
	if (process.argv[3] === "measure") throw "measured";

	// The drive goes away while Linux reads. It waits, and then it goes on.
	await t.must("cd /home/user; echo two > new; sync; echo 3 > /proc/sys/vm/drop_caches");
	const now = await sum();
	await t.must("echo 3 > /proc/sys/vm/drop_caches");
	renameSync(file, `${file}-away`);
	let done = false;
	const read = sum().then((x) => { done = true; return x; });
	await until(async () => /Linux waits/.test(await text("cover")), "the page says that Linux waits");
	await sleep(3000);
	assert.equal(done, false, "the read waits");
	renameSync(`${file}-away`, file);
	t0 = Date.now();
	assert.equal(await read, now);
	say(`away: Linux waited, and went on ${Date.now() - t0} ms after the file was back; cover: "${await text("cover")}"`);

	// Another file in its place, while Linux runs.
	await t.must("echo 3 > /proc/sys/vm/drop_caches");
	renameSync(file, `${file}-good`);
	copyFileSync(`${file}-good`, file);
	truncateSync(file, statSync(file).size - 5000);
	done = false;
	const again = sum().then((x) => { done = true; return x; });
	await until(async () => /was changed/.test(await text("cover")), "the page says that the file is another one");
	await sleep(2500);
	assert.equal(done, false);
	renameSync(`${file}-good`, file);
	assert.equal(await again, now);
	say("another file: Linux waited, and went on with the right one");

	// A part of the file is damaged. Linux waits; with a good file it goes on, and without one the user decides.
	await t.must("echo 3 > /proc/sys/vm/drop_caches");
	copyFileSync(file, `${file}-good`);
	const { sections: { disk } } = await readEnvelope(new Blob([readFileSync(file)])), bad = readFileSync(file);
	bad.fill(0xff, disk.at + (disk.bytes >> 1), disk.at + (disk.bytes >> 1) + 300_000);
	writeFileSync(file, bad);
	done = false;
	const third = sum().then((x) => { done = true; return x; });
	await until(async () => /was changed|is damaged/.test(await text("cover")), "the page says what happened");
	say(`damaged: ${await text("cover")}`);
	if (/was changed/.test(await text("cover"))) await until(async () => /is damaged/.test(await text("cover")), "the damaged part is found after the file is open again", 15_000);
	await sleep(2500);
	assert.equal(done, false, "Linux waits");
	renameSync(`${file}-good`, file);
	await t.p.click("#notice button");
	assert.equal(await third, now);
	say("damaged: Linux waited, and went on with the good file");

	// The same at a start: another file, no file, and then the file at a new place.
	await t.must("sync");
	await b.close();
	renameSync(file, join(drive, "moved.bunix"));
	await start();
	await t.waitView("problem");
	say(`no file: ${(await text("problem-list")).slice(0, 90)}...`);
	assert.match(await text("problem-list"), /cannot read this file now/);
	copyFileSync(join(drive, "moved.bunix"), file);
	truncateSync(file, statSync(file).size - 5000);
	await t.p.click("#again");
	await until(async () => /another file in its place/.test(await text("problem-list")), "a changed file is refused");
	rmSync(file);
	await pick("moved.bunix");
	await t.p.click("#problem-file");
	await until(() => page("bunix.session?.state === 'running'"), "Linux runs from the new place");
	assert.equal(await sum(), now);
	say("moved: Linux runs from the picked place");

	// Save over the file. Then all is in the file, and the browser has nothing.
	await t.must("cd /home/user; head -c 8000000 /dev/urandom > new; rm -f /root/x; sync");
	const last = await sum(), size0 = statSync(join(drive, "moved.bunix")).size, used0 = await changes();
	t0 = Date.now();
	assert.equal(await page("bunix.storage.saveOver()"), true);
	const ms = Date.now() - t0;
	await sleep(1500);
	say(`save over: ${ms} ms; file ${(size0 / MiB).toFixed(0)} -> ${(statSync(join(drive, "moved.bunix")).size / MiB).toFixed(0)} MiB; browser ${(used0 / MiB).toFixed(0)} -> ${(await changes() / MiB).toFixed(0)} MiB`);
	await t.must("echo 3 > /proc/sys/vm/drop_caches");
	assert.equal(await sum(), last, "Linux goes on with the new file");
	await b.close();
	// A new time of the file alone is no other file.
	utimesSync(join(drive, "moved.bunix"), new Date(), new Date());
	await start();
	await until(() => page("bunix.session?.state === 'running'"), "a start from the new file", 90_000);
	assert.equal(await sum(), last);
	say("after a start: all there");
	console.log("ok");
} catch (e) {
	process.exitCode = e === "measured" ? 0 : 1;
	console.log(e === "measured" ? "ok: only measured" : `FAILED: ${(e as Error).stack}`);
	console.log(await t?.report().then((r) => `${r.view}\n${r.log.slice(-25).join("\n")}`, String), await text("problem-list").catch(() => ""), b?.console.slice(-10).join("\n"));
	await t?.p.screenshot({ path: `${dir}.png` }).catch(() => {});
} finally {
	await b?.close();
	await s.stop();
	for (const d of [dir, `${dir}-drive`]) rmSync(d, { recursive: true, force: true });
}
