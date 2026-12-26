// SPDX-License-Identifier: 0BSD
// Saved files in a real Chromium: save, open beside another machine, open on
// a site that has changed, files that are damaged, and files of a stranger.
//   node app/test/files.ts [CASE...]
//   `foreign` also needs the variables of build.sh

import { createHash, randomBytes } from "node:crypto";
import { readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { readEnvelope, type Head } from "../src/envelope.ts";
import type { Published } from "../src/releases.ts";
import { main, type Bench } from "./case.ts";
import { forge, places as placesOf, type Forged } from "./forge.ts";
import { otherImage, readSite, Switch } from "./builds.ts";
import { sleep, type Tab } from "./site.ts";
import { words } from "../src/words.ts";

const ID = "cat /etc/hostname /etc/machine-id 2>/dev/null; true";
/** This browser has no file picker, as Brave: the page then gives a download. */
const NO_PICKER = "delete globalThis.showSaveFilePicker; delete globalThis.showDirectoryPicker;";
/** A program that only the memory knows. */
const COUNTER = "nohup sh -c 'i=0; while :; do i=$((i+1)); echo $i >/run/count; sleep 0.1; done' >/dev/null 2>&1 &";
const counter = async (t: Tab) => Number(await t.must("cat /run/count 2>/dev/null || echo -1"));
const count = (t: Tab): Promise<number> => t.p.evaluate("bunix.machines.list().then((l) => l.length)");
/** The notice of the page. */
const said = (t: Tab): Promise<string> => t.p.evaluate("document.getElementById('notice').hidden ? '' : document.getElementById('notice-text').textContent");
/** All directories of machines, also of those that are not ready. */
const places = (t: Tab): Promise<number> => t.p.evaluate(`(async () => { const b = await navigator.storageBuckets?.open("web-disk"), r = await (b ?? navigator.storage).getDirectory(), m = await r.getDirectoryHandle("machines-2", { create: true }); let n = 0; for await (const _ of m.keys()) n++; return n; })()`);

async function wait(fn: () => Promise<unknown>, what: string, ms = 60_000): Promise<void> {
	for (const end = Date.now() + ms; !(await fn());) {
		if (Date.now() > end) throw new Error(`waited ${ms} ms for: ${what}`);
		await sleep(100);
	}
}

/** Pick a file as a user does. `yes`: also answer the question. */
async function open(t: Tab, file: string, yes = true): Promise<void> {
	const pick = t.p.waitForEvent("filechooser", { timeout: 10_000 });
	if (await t.view() === "setup") await t.p.click("#setup-open");
	else {
		await t.p.click("#m-more");
		await t.p.click("[data-do=open]");
	}
	await (await pick).setFiles(file);
	if (!yes) return;
	await wait(() => t.p.evaluate("document.getElementById('d-ask').open"), "the question before a file is opened");
	await t.p.click("#ask-yes");
}

async function save(x: Bench, t: Tab, kind: "whole" | "small"): Promise<string> {
	const to = `${x.dir}-${kind}.bunix`;
	await t.p.click("#m-save");
	await t.p.click(`#save-${kind}`);
	const [d] = await Promise.all([t.p.waitForEvent("download", { timeout: 120_000 }), t.p.click("#save-ok")]);
	await d.saveAs(to);
	await wait(async () => (await said(t)).startsWith(words.download), "the notice after the save");
	x.note(`the file ${kind}: ${(statSync(to).size / 1e6).toFixed(1)} MB`);
	return to;
}

const imageHere = (t: Tab) => wait(() => t.p.evaluate("bunix.session.machine.stats?.offline"), "the whole image is on the disk", 180_000);

/** A machine with a file of its own, and its two saved files. */
async function saved(x: Bench): Promise<{ t: Tab; small: string; whole: string; sum: string; id: string }> {
	const t = await x.first(NO_PICKER);
	await t.waitRunning();
	const id = await t.must(ID), sum = await t.must("head -c 3000000 /dev/urandom >/home/user/big; sha256sum </home/user/big; sync");
	await t.must(COUNTER);
	await imageHere(t);
	const small = await save(x, t, "small"), whole = await save(x, t, "whole");
	x.ok(await counter(t) > 0, "Linux goes on during a save");
	return { t, small, whole, sum, id };
}

/** Another browser of another person. */
async function elsewhere(x: Bench): Promise<Tab> {
	await x.b.close();
	rmSync(x.dir, { recursive: true, force: true });
	(x as { dir: string }).dir = `${x.dir}-2`;
	rmSync(x.dir, { recursive: true, force: true });
	await x.browser();
	const t = await x.tab(NO_PICKER);
	await t.waitView("setup");
	return t;
}

const drop = (...files: string[]) => files.forEach((f) => rmSync(f, { force: true }));
const BAD = words.badFile;

/** Fail only the final directory sync in the import worker. The disk still has room. */
async function fullDuringImport(x: Bench, t: Tab, file: string, tree: string): Promise<void> {
	const first = x.s.options.first, path = "/test-image-quota.js", seen = "/test-image-quota-seen";
	const worker = `/p/${readSite(x.s.dir).site.build}/files-worker.js`;
	x.s.options.first = (req, res, url) => {
		if (url === seen) return !!res.writeHead(204).end();
		if (url !== path) return first?.(req, res, url) ?? false;
		return !!res.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-store", "cross-origin-embedder-policy": "require-corp" }).end(`
			import ${JSON.stringify(worker)};
			const get = FileSystemDirectoryHandle.prototype.getDirectoryHandle;
			FileSystemDirectoryHandle.prototype.getDirectoryHandle = async function(name, options) {
				if (this.name === ${JSON.stringify(tree)} && options?.create && name.startsWith("churn-")) {
					await fetch(${JSON.stringify(seen)});
					throw new DOMException("full", "QuotaExceededError");
				}
				return get.call(this, name, options);
			};
		`);
	};
	await t.p.evaluate(`globalThis.Worker = class extends Worker {
		constructor(url, options) { super(options?.name === "files" ? ${JSON.stringify(path)} : url, options); }
	}`);
	try {
		await open(t, file);
		await wait(async () => x.s.asked.includes(seen) && /space|room|tab/i.test(await said(t)), "the final storage error reaches the page");
		x.eq(await said(t), words.noRoomFile, "the drive has no room for it");
		x.eq(await count(t), 0, "the failed import published no machine");
		x.eq(await places(t), 0, "the failed import removed its unfinished machine");
	} finally {
		await t.p.evaluate("globalThis.Worker = Object.getPrototypeOf(globalThis.Worker)");
		x.s.options.first = first;
	}
}

await main({
	/** Open a file in another browser, and beside a machine that runs. Erase is an act of its own, for one machine. */
	open: { async run(x) {
		const a = await saved(x);
		let t = await elsewhere(x);
		await open(t, a.whole);
		let r = await t.waitRunning();
		x.eq(r.how, "booted", "the machine of the file");
		x.eq(await t.must("sha256sum </home/user/big"), a.sum, "the file in the other browser");
		x.eq(await t.must(ID), a.id, "it is the same machine");

		await t.must("echo new >/home/user/new; sync");
		await t.must(COUNTER);
		const first = await t.p.evaluate("bunix.record.id") as string;
		await open(t, a.small, false);
		await wait(() => t.p.evaluate("document.getElementById('d-ask').open"), "the question");
		x.match(await t.p.textContent("#d-ask"), /can't reach this PC or your other copies of Linux/);
		await t.p.click("#d-ask button[value=close]");
		x.eq(await places(t), 1, "machines after a No");
		await open(t, a.small);
		await wait(async () => await t.p.evaluate("bunix.record.id") !== first, "the other machine");
		r = await t.waitRunning();
		// PC is the place of the image for folders of the PC.
		x.eq(await t.must("ls /home/user | grep -v '^PC$'"), "big", "the machine of the file");
		x.eq(await count(t), 2, "machines");

		await t.p.evaluate("bunix.session.sleep()");
		await t.p.goto(`${x.s.url}?m=${first}`);
		r = await t.waitRunning();
		x.eq(r.how, "resumed", "the first machine");
		x.ok(await counter(t) > 0, "its program goes on");
		x.eq(await t.must("cat /home/user/new"), "new", "its file");

		await t.p.evaluate("void bunix.menu.do('erase')");
		await t.p.waitForFunction("document.getElementById('d-ask').open", null, { timeout: 60_000 });
		x.match(await t.p.textContent("#d-ask"), /nobody can bring them back/);
		await t.p.click("#ask-yes");
		await wait(async () => await t.view() !== "machine", "the machine goes away");
		// The address named the machine that is gone. The other one is there.
		await t.waitRunning();
		x.eq(await t.must("ls /home/user | grep -v '^PC$'"), "big", "the machine of the file, after the erase");
		x.eq(await count(t), 1, "machines after the erase");
		x.ok(!(await t.p.evaluate("bunix.machines.list().then((l) => l.map((r) => r.id).join())") as string).includes(first), "the machine that the user erased");
		drop(a.small, a.whole);
	} },

	/** The selected folder gets a new standalone backup even when the user repeats a name. */
	backups: { async run(x) {
		const t = await x.first(`globalThis.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle("backup-test", { create: true });`);
		await t.waitRunning();
		const store = `(await (await navigator.storage.getDirectory()).getDirectoryHandle("backup-test"))`;
		const hash = (name: string) => t.p.evaluate(`(async () => {
			const f = await (await ${store}.getFileHandle(${JSON.stringify(name)})).getFile();
			return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await f.arrayBuffer()))).join();
		})()`);
		const backup = async (expected: string) => {
			await t.p.click("#m-save");
			await t.p.click("#save-small");
			await t.p.fill("#d-save input[type=text]", "work");
			await t.p.click("#save-ok");
			await wait(async () => (await said(t)).startsWith(`${expected} — ${words.saved}`), `verified ${expected}`);
		};
		await t.must("echo first >/home/user/m; sync");
		await backup("work.bunix");
		const first = await hash("work.bunix");
		await t.must("echo second >/home/user/m; sync");
		await backup("work-2.bunix");
		x.eq(await hash("work.bunix"), first, "the first file is unchanged");
		x.ok(await hash("work-2.bunix") !== first, "the second file contains a different save");
	} },

	/** Files with damage and files that lie change nothing, and the machine beside them runs on. */
	bad: { async run(x) {
		const { t, small, whole, sum } = await saved(x), all = readFileSync(small), big = readFileSync(whole), file = `${x.dir}-bad.bunix`;
		const flip = (b: Buffer, at: number) => {
			const c = Buffer.from(b);
			c[at]! ^= 1;
			return c;
		};
		const { about, sections } = await readEnvelope(new Blob([all])), { disk } = sections, h = await readEnvelope(new Blob([big])), pack = all.subarray(disk.at, disk.at + disk.bytes);
		const other = "b".repeat(64), evil = "<img src=x onerror=globalThis.pwned=1><script>globalThis.pwned=1</script>";
		/** The disk of the small file under another head. */
		const lie = (o: object, f: Partial<Forged> = {}) => Buffer.from(forge({ head: { about: { ...about, ...o }, sections: [{ kind: "disk", ...placesOf([pack])[0] }] }, body: [pack], ...f }));
		const before = await places(t);
		for (const [what, bytes, want, asks] of [
			["half of the file", all.subarray(0, all.length >> 1), BAD], ["a changed byte in the head", flip(all, all.length - 100), BAD], ["a changed byte in the disk", flip(all, disk.at + (disk.bytes >> 1)), BAD, true],
			["a changed byte in the image", flip(big, h.sections.image!.at + (h.sections.image!.bytes >> 1)), BAD, true], ["another file", Buffer.from("hello, this is a text"), BAD],
			["a head of 4 GB", lie({}, { headBytes: 0xffffffff }), BAD], ["a script as the system", lie({ system: evil }), BAD], ["a path as the image", lie({ image: "../../../sw.js" }), BAD],
			["a script as the time", lie({ saved: evil }), BAD], ["a path as the machine", lie({ machine: { ...about.machine, id: "../../machines" } }), BAD],
			["an image that nobody has", lie({ image: other }), words.missingParts, true],
			["a newer file", lie({}, { magic: "BUNIX-3\n" }), words.newerFile], ["a file that asks for a new feature", lie({}, { refuse: 4 }), words.newerFile],
			["a file of an old test version", oldFile(evil), words.olderFile],
			["another disk than the head says", foreignDisk(about, pack), [words.otherDisk, words.badFile], true],
		] as [string, Buffer, string | string[], boolean?][]) {
			writeFileSync(file, bytes);
			await open(t, file, asks ?? false);
			await wait(async () => [want].flat().includes(await said(t)), `the notice for ${what}: ${await said(t)}`);
			await t.p.click("#notice button");
			x.eq([await count(t), await places(t)], [1, before], `machines after ${what}`);
		}
		x.eq(await t.p.evaluate("globalThis.pwned ?? null"), null, "a script of a file");
		x.eq(await t.must("sha256sum </home/user/big"), sum, "the file in Linux after bad files");
		x.ok(await counter(t) > 0, "the program still runs");
		drop(small, whole, file);
	} },

	/** A full drive during import must release the space for a different machine in the same wizard. */
	"quota-cleanup": { async run(x) {
		const a = await saved(x), now = process.env.OUT!, other = otherImage(`${x.dir}-other`), show = new Switch(x, now);
		try {
			await show.to(other);
			const t = await elsewhere(x), original = readSite(now), tree = original.release.parts[original.system.image]!.tree!;
			const bytes = () => t.p.evaluate<number, void>(`(async () => {
				const bucket = await navigator.storageBuckets?.open("web-disk");
				const root = await (bucket ?? navigator.storage).getDirectory();
				async function total(dir) {
					let n = 0;
					for await (const child of dir.values()) n += child.kind === "file" ? (await child.getFile()).size : await total(child);
					return n;
				}
				try { return await total(await (await root.getDirectoryHandle("images")).getDirectoryHandle(${JSON.stringify(tree)})); }
				catch (e) { if (e.name === "NotFoundError") return 0; throw e; }
			})()`);
			x.eq(await bytes(), 0, "the image store before import");
			await t.p.evaluate(`const clean = bunix.clean.bind(bunix);
				bunix.clean = () => globalThis.afterImportClean = clean();`);
			await fullDuringImport(x, t, a.whole, tree);
			await wait(() => t.p.evaluate("!!globalThis.afterImportClean"), "the import asked for cleanup");
			const result = await t.p.evaluate("globalThis.afterImportClean"), left = await bytes();
			x.note(`After the storage error: cleanup ${JSON.stringify(result)}, image files ${left} bytes.`);
			await t.p.reload();
			await t.waitView("setup");
			x.eq(await bytes(), 0, "a reload reclaims the same image");
			x.eq(left, 0, "the failed import releases its space without a reload");
		} finally {
			show.end();
			rmSync(other, { recursive: true, force: true });
			drop(a.small, a.whole);
		}
	} },

	/** The site changes: it still opens the files of the releases that it lists, and others only with their image, with the kernel of the site. */
	foreign: { async run(x) {
		const a = await saved(x), now = process.env.OUT!, other = otherImage(`${x.dir}-other`), show = new Switch(x, now);
		await show.to(other);
		let t = await elsewhere(x);
		await open(t, a.small);
		await wait(async () => (await said(t)).includes(words.missingParts), "the answer to a small file on a site that never had the image");
		x.eq(await places(t), 0, "machines after that");
		const original = readSite(now);
		await fullDuringImport(x, t, a.whole, original.release.parts[original.system.image]!.tree!);
		await open(t, a.whole);
		let r = await t.waitRunning();
		x.eq(r.how, "booted", "it starts from its disk");
		x.eq(await t.must("sha256sum </home/user/big"), a.sum, "the file");
		x.eq(await t.p.evaluate("bunix.session.system.image"), readSite(now).system.image, "the image of the file");
		await t.p.reload();
		await t.waitRunning();
		x.eq(await t.must("sha256sum </home/user/big"), a.sum, "the file at the next visit");

		// Back up the imported machine while this site still lacks its image.
		await imageHere(t);
		const backup = await save(x, t, "whole"), damaged = `${x.dir}-foreign-damaged.bunix`;
		try {
			t = await elsewhere(x);
			const bytes = readFileSync(backup), head = await readEnvelope(new Blob([bytes]));
			bytes[head.sections.image!.at + 4096]! ^= 1;
			writeFileSync(damaged, bytes);
			await open(t, damaged);
			await wait(async () => (await said(t)) === BAD, "the damaged foreign image is refused");
			x.eq(await places(t), 0, "the damaged copy created no machine");
			await open(t, backup);
			await t.waitRunning();
			x.eq(await t.must("sha256sum </home/user/big"), a.sum, "the backup restores the user's file in an empty profile");
		} finally { drop(damaged, backup); }

		// The site lists the old release now, as each publishing does.
		const old = readSite(now), list = `${other}/releases.json`, was = JSON.parse(readFileSync(list, "utf8")) as Published;
		writeFileSync(list, JSON.stringify({ ...was, releases: [...was.releases, old.site.release], images: { ...was.images, [old.system.image]: old.site.release } }));
		x.s.options.first = (_, res, path) => {
			const f = /^\/(c\/[0-9a-f]{64}\/[^/]+)$/.exec(path)?.[1];
			if (!f || show.has(f) || !path.includes(old.system.image) && !path.includes(old.site.release)) return false;
			return !!res.writeHead(200, { "content-type": "application/octet-stream", "cross-origin-resource-policy": "same-origin" }).end(readFileSync(`${now}/${f}`));
		};
		t = await elsewhere(x);
		await open(t, a.small);
		r = await t.waitRunning();
		x.eq(await t.must("sha256sum </home/user/big"), a.sum, "a small file on a site that lists its release");
		x.eq(await t.p.evaluate("bunix.session.system.runtime"), readSite(other).system.runtime, "the scripts are those of the site");
		x.eq(await t.p.evaluate("[bunix.session.system.desktop, document.getElementById('m-desktop').hidden]"), [null, true], "a Linux with text only has no desktop, whatever the site offers");
		rmSync(other, { recursive: true });
		show.end();
		drop(a.small, a.whole);
	} },

	/** The user starts the first machine while a file opens: both are there at the end, and no program ends. */
	both: { async run(x) {
		const a = await saved(x), t = await elsewhere(x);
		await open(t, a.whole);
		await wait(async () => /^Opening the file/.test(await said(t)), "the import");
		await t.p.evaluate("void bunix.first()");
		await wait(async () => await count(t) === 2, "both machines", 120_000);
		await t.waitRunning();
		const list = await t.p.evaluate("bunix.machines.list().then((l) => l.map((r) => [r.id, r.parent && 'machine' in r.parent]))") as [string, boolean][], first = list.find(([, file]) => !file)![0], now = await t.p.evaluate("bunix.record.id") as string;
		x.note(`the tab shows the ${now === first ? "first machine" : "machine of the file"}: ${await said(t)}`);
		if (now === first) await wait(async () => (await said(t)).includes(words.openBeside), "where the other machine is");
		await t.p.goto(`${x.s.url}?m=${list.find(([, file]) => file)![0]}`);
		await t.waitRunning();
		x.eq(await t.must("sha256sum </home/user/big"), a.sum, "the machine of the file");
		await t.p.goto(`${x.s.url}?m=${first}`);
		await t.waitRunning();
		// The image can have a place for the folders of the PC.
		x.eq(await t.must("ls /home/user | grep -vx PC || true"), "", "the first machine");
		drop(a.small, a.whole);
	} },

	/** The browser is killed while it opens a file: the next visit has the old machine, and nothing of the new one. */
	cut: { async run(x) {
		const a = await saved(x);
		let { t } = a;
		await open(t, a.whole);
		await wait(async () => /^Opening the file/.test(await said(t)) && await places(t) === 2, "the import");
		x.b.kill("browser");
		await x.b.gone();
		await x.browser();
		t = await x.tab(NO_PICKER);
		await t.mayStartAnew("the browser died while Linux worked and a file was opened");
		x.eq(await count(t), 1, "machines after a kill");
		x.eq(await t.must("sha256sum </home/user/big"), a.sum, "the machine that was there");
		await wait(async () => await places(t) === 1, "the rest of the import goes away");
		drop(a.small, a.whole);
	} },
});

/** A file as the first test versions wrote it, with a script in place of the kernel's worker. */
function oldFile(evil: string): Buffer {
	const code = Buffer.from("globalThis.pwned = 1; new BroadcastChannel('pwned').postMessage(1);"), d = createHash("sha256").update(code).digest("hex");
	const head = Buffer.from(JSON.stringify({ format: 1, saved: 1, system: evil, release: { format: 1, title: evil, system: evil, systems: {}, parts: { [d]: { role: "runtime", files: ["vm-worker.js"], bytes: code.length } } }, sections: [{ part: d, files: [["vm-worker.js", code.length]] }, { disk: "pack" }], needs: [] }));
	const first = Buffer.alloc(12, "BUNIX-1\n");
	first.writeUInt32LE(head.length, 8);
	return Buffer.concat([first, head, code, randomBytes(5000)]);
}

/** The head names an image that the file brings, and the disk lies on another one. */
function foreignDisk(about: Head["about"], pack: Buffer): Buffer {
	const image = randomBytes(1 << 20), digest = createHash("sha256").update(image).digest("hex");
	return Buffer.from(forge({ head: { about: { ...about, image: digest }, sections: placesOf([image, pack]).map((p, i) => ({ kind: i ? "disk" : "image", ...p })) }, body: [image, pack] }));
}
