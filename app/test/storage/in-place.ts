// SPDX-License-Identifier: 0BSD
// Run a Linux from a native file, recover blocked reads, and export to a separate file.
// node app/test/storage/in-place.ts [MIB [measure]]

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, createReadStream, mkdirSync, readFileSync, renameSync, rmSync, statSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Chrome, profile, PROMPT, sleep, Tab, TestSite } from "../site.ts";
import { readEnvelope } from "../../src/envelope.ts";
import { words } from "../../src/words.ts";
import { launchFolderBrowser, allow, drop } from "./user-dir.ts";

const MiB = 1048576, data = Number(process.argv[2] ?? 60), say = (l: string) => console.log(`  ${l}`);
const s = await new TestSite().start(), dir = profile("in-place"), drive = `${dir}-drive/Work`, file = join(drive, "linux.bunix"), restored = `${dir}-restore`;
mkdirSync(drive, { recursive: true });
for (const p of [dir, restored]) allow(p, s.url.replace(/\/$/, ""), [{ path: drive, directory: true }]);
let b!: Chrome, t!: Tab;
const page = <T>(js: string): Promise<T> => t.p.evaluate(js), text = (id: string) => page<string>(`document.getElementById("${id}").hidden ? "" : document.getElementById("${id}").innerText`);
const start = async (p = dir) => {
	b = await launchFolderBrowser(p);
	t = await Tab.open(b, s);
};
const until = async (fn: () => Promise<unknown>, what: string, ms = 60_000) => {
	for (const end = Date.now() + ms; !(await fn().catch(() => false)); await sleep(50)) if (Date.now() > end) throw new Error(`waited for: ${what}`);
};
const other = async (before: string) => {
	await until(() => page(`bunix.session?.record.id !== "${before}" && bunix.session?.state === "running"`), "the machine from the file", 120_000);
	await until(() => t.must("echo up"), "an answer of Linux");
};
const pick = async (name: string) => {
	await drop(b, t.p, drive);
	await page("bunix.offered.place = true");
	await page(`dropped.getFileHandle("${name}").then((h) => { globalThis.showOpenFilePicker = async () => [h]; })`);
};
const open = async (name: string, how: "copy" | "place") => {
	const before = await page<string>("bunix.session.record.id");
	await pick(name);
	await t.p.click("#m-more");
	await t.p.click("[data-do=open]");
	await until(() => page("document.getElementById('d-open').open"), "the question");
	await t.p.click(`#open-${how}`);
	const t0 = Date.now();
	await t.p.click("#open-ok");
	await other(before);
	return Date.now() - t0;
};
const sum = () => t.must("cd /home/user && sha256sum big small new 2>/dev/null | sha256sum | cut -c1-16; cat /sys/fs/ext4/*/errors_count | sort -u", "root", 170_000);
const changes = () => page<number>("bunix.storage.use().then((u) => u.drive.changes)");
async function fileHash(path: string): Promise<string> {
	const hash = createHash("sha256");
	for await (const bytes of createReadStream(path)) hash.update(bytes);
	return hash.digest("hex");
}

try {
	await start();
	await t.make();
	await t.waitRunning();
	await t.waitText(PROMPT);
	await t.must(`cd /home/user && head -c ${data * MiB} /dev/urandom > big && echo one > small && sync`, "root", 200_000);
	const want = await sum();
	await drop(b, t.p, drive);
	let t0 = Date.now();
	await page(`dropped.getFileHandle("linux.bunix", { create: true }).then((to) => bunix.session.saveTo({ to, about: bunix.storage.about(bunix.session.record, bunix.session.release), whole: false }))`);
	say(`saved ${(statSync(file).size / MiB).toFixed(0)} MiB in ${Date.now() - t0} ms`);
	const id = await page<string>("bunix.session.record.id");

	for (const how of ["copy", "place"] as const) {
		const up = await open("linux.bunix", how), used = await changes(), ready = await page<number>("bunix.session.readyMs");
		const t1 = Date.now();
		await t.must("cat /home/user/big > /dev/null", "root", 170_000);
		const first = Date.now() - t1;
		assert.equal(await sum(), want, how);
		say(`${how}: ${up} ms to an answer, ${Math.round(ready)} ms for start, ${(used / MiB).toFixed(0)} MiB in the browser, first read ${first} ms (${(data * 1000 / first).toFixed(0)} MiB/s)`);
	}
	assert.notEqual(await page("bunix.session.record.id"), id);
	if (process.argv[3] === "measure") throw "measured";

	await t.must("cd /home/user; echo two > new; sync; echo 3 > /proc/sys/vm/drop_caches");
	const now = await sum();
	await t.must("echo 3 > /proc/sys/vm/drop_caches");
	renameSync(file, `${file}-away`);
	let done = false;
	const read = sum().then((x) => { done = true; return x; });
	void read.catch(() => {});
	await until(async () => (await page<string>("document.body.innerText")).includes(words.storage.baseLost), "the page says that Linux waits");
	await sleep(3000);
	assert.equal(done, false);
	renameSync(`${file}-away`, file);
	t0 = Date.now();
	assert.equal(await read, now);
	say(`drive returned: reads resumed after ${Date.now() - t0} ms`);

	await t.must("echo 3 > /proc/sys/vm/drop_caches");
	renameSync(file, `${file}-good`);
	copyFileSync(`${file}-good`, file);
	truncateSync(file, statSync(file).size - 5000);
	done = false;
	const again = sum().then((x) => { done = true; return x; });
	void again.catch(() => {});
	await until(async () => (await text("cover")).includes(words.storage.baseChanged), "the changed-file notice");
	await sleep(2500);
	assert.equal(done, false);
	renameSync(`${file}-good`, file);
	assert.equal(await again, now);

	await t.must("echo 3 > /proc/sys/vm/drop_caches");
	copyFileSync(file, `${file}-good`);
	const { sections: { disk } } = await readEnvelope(new Blob([readFileSync(file)])), bad = readFileSync(file);
	bad.fill(0xff, disk.at + (disk.bytes >> 1), disk.at + (disk.bytes >> 1) + 300_000);
	writeFileSync(file, bad);
	done = false;
	const third = sum().then((x) => { done = true; return x; });
	void third.catch(() => {});
	await until(async () => (await text("cover")).includes(words.storage.baseDamaged), "the damaged part is identified");
	await sleep(2500);
	assert.equal(done, false);
	renameSync(`${file}-good`, file);
	await t.p.click('#notice-buttons button:text-is("Try again")');
	assert.equal(await third, now);

	await t.must("sync");
	const mine = await page<string>("bunix.session.record.id");
	await b.close();
	const moved = join(drive, "moved.bunix");
	renameSync(file, moved);
	await start();
	// This browser has more than one machine: the user opens this one from the list.
	await t.p.goto(`${s.url}?m=${mine}`);
	await t.waitView("problem");
	assert.ok((await text("problem-list")).includes(words.codes["disk-away"]!), "the page says what to do about the file");
	copyFileSync(moved, file);
	truncateSync(file, statSync(file).size - 5000);
	await t.p.click("#again");
	await until(async () => (await text("problem-list")).includes(words.codes["disk-changed"]!), "a different file is refused at startup");
	rmSync(file);
	await pick("moved.bunix");
	await t.p.click("#problem-file");
	await until(() => page("bunix.session?.state === 'running'"), "restart from the picked file");
	assert.equal(await sum(), now);

	await t.must("cd /home/user; head -c 8000000 /dev/urandom > new; sync; echo 3 >/proc/sys/vm/drop_caches");
	const last = await sum(), before = await fileHash(moved);
	await t.must("echo 3 >/proc/sys/vm/drop_caches");
	const live = join(drive, "original-at-new-place.bunix");
	renameSync(moved, live);
	const waiting = sum();
	void waiting.catch(() => {});
	await until(async () => (await page<string>("document.body.innerText")).includes(words.storage.baseLost), "live relocation");
	await pick("original-at-new-place.bunix");
	await t.p.click('#notice-buttons button:text-is("Choose the file")');
	assert.equal(await waiting, last);
	await until(() => page("bunix.session.record.storage.base.name === 'original-at-new-place.bunix'"), "the accepted live handle is stored");

	await assert.rejects(page("bunix.storage.saveOver()"));
	await assert.rejects(page(`dropped.getFileHandle("original-at-new-place.bunix").then(to => bunix.session.saveTo({to, about:bunix.storage.about(bunix.session.record,bunix.session.release), whole:false}))`));
	assert.equal(await fileHash(live), before, "both routes preserved the attached native base");
	await page(`window.showSaveFilePicker = async () => dropped.getFileHandle("separate.bunix", {create:true})`);
	t0 = Date.now();
	await t.p.click("#m-save");
	await t.p.waitForFunction("document.getElementById('d-save').open");
	await t.p.click("#save-small");
	await t.p.click("#save-ok");
	await until(async () => (await text("notice-text")).includes(words.saved), "the separate export was verified", 120_000).catch(async (e) => { throw new Error(`${(e as Error).message}: ${await page("JSON.stringify([document.body.dataset.view, document.getElementById(\x27notice-text\x27).textContent, [...document.querySelectorAll(\x27dialog[open]\x27)].map((d) => d.innerText), bunix.log.slice(-4)])")}`); });
	assert.equal(await fileHash(live), before);
	say(`separate export: ${statSync(join(drive, "separate.bunix")).size} bytes in ${Date.now() - t0} ms; native base unchanged`);
	await b.close();
	utimesSync(live, new Date(), new Date());
	await start();
	await t.p.goto(`${s.url}?m=${mine}`);
	await until(() => page("bunix.session?.state === 'running'"), "restart with the overlay", 90_000);
	assert.equal(await sum(), last);
	await b.close();

	await start(restored);
	await t.make();
	await t.waitRunning();
	await open("separate.bunix", "copy");
	assert.equal(await sum(), last, "a different profile restored the separate export");
	console.log("ok");
} catch (e) {
	process.exitCode = e === "measured" ? 0 : 1;
	console.log(e === "measured" ? "ok: only measured" : `FAILED: ${(e as Error).stack}`);
	console.log(await t?.report().then((r) => `${r.view}\n${r.log.slice(-25).join("\n")}`, String), await text("problem-list").catch(() => ""), b?.console.slice(-10).join("\n"));
	await t?.p.screenshot({ path: `${dir}.png` }).catch(() => {});
} finally {
	await b?.close();
	await s.stop();
	for (const d of [dir, `${dir}-drive`, restored]) rmSync(d, { recursive: true, force: true });
}
