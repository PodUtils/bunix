// SPDX-License-Identifier: 0BSD
// Machines whose files lie on layers over the image, in a real Chromium. The
// site must have a selection (LAYERS of build.sh), whatever is in it.
//   node app/test/layers.ts --make DIR     Make two EROFS disks for the configured system.
//   node app/test/layers.ts --guest DIR    Check both disks across an SDK snapshot.
//   SYSTEMS=DIR/system LAYERS=DIR/layers FEATURES=all sh app/build.sh page
//   node app/test/layers.ts [CASE...]
//
//   start    a machine on the layers of a selection: first start, a later visit from the memory, a start from the disk
//   setup    the wizard with the programs of a selection and one from the package manager
//   file     both kinds of saved files, opened in another browser
//   missing  a new machine without one of its layers waits, the page says why, and it goes on when the layer comes
//   part     a part of a layer is gone from the drive and does not come: the page gets it again, asks, and starts the plain Linux, without any layer, with the home of the
//            user; a setting, a program and a database of that time are gone when the layer is back, and those of before are there
//   real     the same with the real layer of the web browser: this case needs the layers of a release, and all others work with small ones too
//   skip     the site does not give a layer to setup: the user goes on without its program (5 minutes)
//   clean    the layer of a deleted machine goes from the drive, and the one that another machine has stays
//   other    a disk never starts on other layers, or on none

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { createReadStream, mkdirSync, mkdtempSync, openAsBlob, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { readEnvelope } from "../src/envelope.ts";
import { words } from "../src/words.ts";
import type { Digest, Release, System } from "../src/release.ts";
import { selectionFor, withSelection } from "../systems/layers.ts";
import { snapshotLayers } from "../systems/snapshot-layers.ts";
import { canBeGolden, packages } from "../systems.ts";
import { main, type Bench } from "./case.ts";
import { leave, open, page, ready } from "./setup-steps.ts";
import { sleep, type Tab } from "./site.ts";

/** The list of the packages in the image: its own system reads it. */
async function packageList(): Promise<string> {
	const sdk = await import(new URL("../.work/sdk/js/node.ts", import.meta.url).href), p = packages()[0]!;
	const vm = await sdk.createKernel({
		worker: true, kernel: readFileSync(p.kernel), memoryMiB: p.system.memoryMiB, cpus: 1, cmdline: p.system.cmdline,
		distro: { kind: "file", path: p.image, sha256: p.root.sha256, readOnly: true },
	});
	try {
		const { exitCode, stdout } = await vm.exec("/bin/cat", ["/var/lib/dpkg/status"], { timeout: 60_000 });
		if (exitCode !== 0 || !stdout.includes("\nPackage: dpkg\n")) throw new Error("the image did not give its list of packages");
		return stdout;
	} finally {
		vm.stop({ reason: "the list is here" });
		await vm.exited;
	}
}

/**
 * Make a private test package as a real selection is: a disk for each of two
 * programs, with a marker file and the names of the files of its package, and
 * a last disk that has the list of all packages. The names are two programs of
 * the catalogue, because the build takes no others.
 */
async function fixture(at: string): Promise<void> {
	const p = packages()[0]!, dir = join(at, "layers", p.id), system = join(at, "system");
	mkdirSync(dir, { recursive: true });
	mkdirSync(system);
	const { guest: _guest, disks: _disks, cmdline: _cmdline, agent: _agent, ...own } = p.system;
	const put = (file: string, value: unknown) => writeFileSync(file, JSON.stringify(value));
	put(join(system, "system.json"), { format: 1, id: p.id, image: p.image, kernel: p.kernel, ...own });
	const features: Record<string, object> = {}, layers: { name: string; sha256: string }[] = [];
	const disk = (id: string, number: string, files: Record<string, string | Buffer>) => {
		const file = join(dir, id + ".erofs"), tree = mkdtempSync(join(at, "tree-"));
		try {
			for (const [path, data] of Object.entries(files)) {
				mkdirSync(dirname(join(tree, path)), { recursive: true });
				writeFileSync(join(tree, path), data);
			}
			execFileSync("mkfs.erofs", ["-T", "0", "-L", "kwlayer-" + number, file, tree], { stdio: "ignore" });
		} finally {
			rmSync(tree, { recursive: true, force: true });
		}
		layers.push({ name: id, sha256: createHash("sha256").update(readFileSync(file)).digest("hex") });
	};
	for (const [id, number] of [["jq", "10"], ["vim", "20"]] as const) {
		const marker = "/usr/lib/kw-layer/id-" + number;
		disk(id, number, {
			[marker]: id + "\n", [`/var/lib/dpkg/info/kw-${id}.list`]: marker + "\n",
			[`/var/lib/dpkg/info/kw-${id}.md5sums`]: `${createHash("md5").update(id + "\n").digest("hex")}  ${marker.slice(1)}\n`,
			// More than one piece, so that a part of it can be missing.
			...(id === "vim" ? { "/usr/lib/kw-layer/padding": Buffer.alloc(5 * 2 ** 20, 19) } : {}),
		});
		features[id] = { group: "daily", needs: id === "vim" ? ["jq"] : [], packages: [], check: ["cat", marker] };
		if (id === "vim") {
			const more = ["jq", "vim"].map((x) => `Package: kw-${x}\nStatus: install ok installed\nArchitecture: all\nVersion: 1\nMaintainer: test <test@example.org>\nDescription: ${x}\n`);
			// It also has a package of the image in a newer version, and says what the list of the image is without all that.
			const plain = await packageList(), newer = plain.replace(/(\nPackage: base-files\n(?:.+\n)*?Version: .+)/, "$1+vim");
			if (newer === plain) throw new Error("the image has no package base-files");
			disk("jq+vim.select", "30", {
				"/usr/lib/kw-layer/id-30": "list\n", "/usr/lib/kw-layer/plain": createHash("sha256").update(plain).digest("hex") + "\n",
				"/var/lib/dpkg/status": [newer.trimEnd() + "\n", ...more].join("\n"),
			});
		}
		put(join(dir, id + ".json"), { schema: "podos-selection-1", system: p.id, base: p.root.sha256, features: Object.keys(features), layers });
	}
	put(join(system, "features.json"), features);
}

if (process.argv[2] === "--make") {
	if (!process.argv[3]) throw new Error("give an empty fixture directory");
	await fixture(process.argv[3]);
	process.exit(0);
}

if (process.argv[2] === "--guest") {
	const at = process.argv[3];
	if (!at) throw new Error("give the fixture directory");
	const sdk = await import(new URL("../.work/sdk/js/node.ts", import.meta.url).href);
	const p = packages()[0]!;
	const options = {
		worker: true, kernel: readFileSync(p.kernel), memoryMiB: p.system.memoryMiB, cpus: 1, cmdline: p.system.cmdline,
		distro: { kind: "file", path: p.image, sha256: p.root.sha256, readOnly: true },
		disks: ["jq", "vim"].map((id) => ({ kind: "file", path: join(at, "layers", p.id, id + ".erofs"), readOnly: true })),
	};
	let vm = await sdk.createKernel(options);
	try {
		const ready = await vm.exec("/bin/sh", ["-c", "echo saved >/tmp/layer-check"], { timeout: 60_000 });
		if (ready.exitCode !== 0) throw new Error("the guest could not write the snapshot marker");
		const restore = await vm.snapshot({ stop: true, dropCaches: true });
		await vm.exited;
		vm = await sdk.createKernel({ ...options, restore });
		const result = await vm.exec("/bin/cat", ["/tmp/layer-check", "/usr/lib/kw-layer/id-10", "/usr/lib/kw-layer/id-20"], { timeout: 60_000 });
		if (result.exitCode !== 0 || result.stdout.trim() !== "saved\njq\nvim") throw new Error("the guest did not restore all three marker files");
		console.log("The restored guest read its saved file and both layers.");
	} finally {
		vm.stop({ reason: "fixture complete" });
		await vm.exited;
	}
	process.exit(0);
}

/** Check all published copies after the last page build. */
if (process.argv[2] === "--goldens") {
	const out = process.env.OUT!, work = process.env.WORK!, pointer = JSON.parse(readFileSync(join(out, "site.json"), "utf8"));
	const r: Release = JSON.parse(readFileSync(join(out, "c", pointer.release, "release.json"), "utf8"));
	let count = 0;
	for (const pkg of packages().filter(canBeGolden)) {
		const p = r.systems[pkg.id]!;
		if (!p.golden) throw new Error(`${pkg.id}: missing plain golden`);
		for (const s of p.selections ?? []) {
			const key = s.features.join("+"), part = s.golden && r.parts[s.golden];
			if (!s.golden || !part || part.role !== "golden") throw new Error(`${pkg.id}: missing golden for ${key}`);
			const file = join(work, "golden", pkg.id, key, "golden.bin"), saved = createHash("sha256");
			await snapshotLayers(file, s.layers, p.diskGiB);
			for await (const bytes of createReadStream(file)) saved.update(bytes);
			const hash = createHash("sha256");
			for (const file of part.files) hash.update(readFileSync(join(out, "c", s.golden, file)));
			if (hash.digest("hex") !== s.golden || saved.digest("hex") !== s.golden) throw new Error(`${key}: incomplete published golden`);
			console.log(`${key}: layer count ${s.layers.length}, golden ${s.golden}`);
			count++;
		}
	}
	if (!count) throw new Error("the site has no selection goldens to check");
	process.exit(0);
}

// This case needs the real desktop selection and both approved goldens.
if (process.argv[2] === "golden-setup") {
	await main({ "golden-setup": { async run(x) {
		const t = await x.tab();
		await t.waitFor("!!globalThis.bunix?.newest");
		const system = x.s.release.system, choices = x.s.main.selections ?? [];
		const selected = choices.find((s) => s.features.join("+") === "desktop");
		x.ok(selected?.golden, "the desktop selection has a golden");
		await t.p.evaluate(`{
			const begin = bunix.begin.bind(bunix);
			globalThis.setupStarts = [];
			bunix.begin = (...args) => {
				const session = begin(...args);
				session.addEventListener("proven", () => setupStarts.push(session.how), { once: true });
				return session;
			};
			void bunix.setup.install(bunix.newest, { format: 1, system: ${JSON.stringify(system)}, features: ["desktop"],
				settings: { name: "", title: "", language: "en-US", keyboard: "us", zone: "Etc/UTC", memoryMiB: null, diskGiB: null } });
		}`);
		await ready(x, t);
		x.eq((await t.p.evaluate("setupStarts") as string[])[0], "source", "the first guest used the desktop golden");
		x.ok(x.s.sentOf(selected!.golden!) > 0, "setup fetched the selected golden");
		x.eq(x.s.sentOf(x.s.main.golden!), 0, "setup skipped the plain golden");
		await t.p.click("#setup button.main");
		await t.waitRunning();
		await t.must("test -s /var/lib/podos/web-menu && icewm --version");
	} } });
}

/** What the initramfs has mounted: the id of each layer, and its words about the safe mode, if there are any. */
const IDS = "cat /usr/lib/kw-layer/id-* 2>/dev/null; grep -v '^kw-data: grew ' /run/kw-overlay.msg 2>/dev/null; true";
const NO_PICKER = "delete globalThis.showSaveFilePicker; delete globalThis.showDirectoryPicker;";

/** The release for a machine with the largest selection of the site. */
function plan(x: Bench): { system: string; release: Release; p: System } {
	const site = x.s.release;
	for (const [system, source] of Object.entries(site.systems)) {
		const p: System = source;
		const s = selectionFor(p, (p.selections ?? []).flatMap((y) => y.features));
		if (!s) continue;
		const release = withSelection(site, system, s);
		return { system, release, p: release.systems[system]! };
	}
	throw new Error("the site has no selection: build it with LAYERS");
}

/** The layer of the last program of a selection. The last layer of all has the list of the packages. */
const lastOf = (r: Release, p: System): Digest => p.layers!.findLast((d) => r.parts[d]!.of?.length) ?? p.layers!.at(-1)!;

/** Make a machine with this release and start it, as the page does with that of the site. */
const make = (t: Tab, o: { release: Release; system: string }): Promise<void> => t.p.evaluate(({ release, system }) => {
	const { bunix } = globalThis as never as { bunix: { newest: Release; first(system: string): Promise<void> } };
	bunix.newest = release;
	void bunix.first(system);
}, o);

/** A new machine that runs on layers. */
async function first(x: Bench): Promise<{ t: Tab; id: string; ids: string; p: System; system: string }> {
	const { release, system, p } = plan(x), t = await x.tab(NO_PICKER);
	await t.waitView("setup");
	await make(t, { release, system });
	await t.waitRunning(240_000);
	const id = await t.p.evaluate("bunix.record.id") as string;
	const ids = await t.must(IDS);
	x.eq(ids.split("\n").length, p.layers!.length, `the layers in the guest: ${ids}`);
	x.note(`${p.layered!.join("+")}: ${p.layers!.length} layers`);
	return { t, id, ids, p, system };
}

async function until(fn: () => Promise<unknown>, what: string, ms = 180_000): Promise<void> {
	for (const end = Date.now() + ms; !(await fn()); await sleep(100)) if (Date.now() > end) throw new Error(`waited ${ms} ms for: ${what}`);
}

/** Take the kept bytes of an image or a layer from the browser. */
async function forget(x: Bench, tree: string): Promise<void> {
	const raw = await x.b.ctx.newPage();
	await raw.goto(`${x.s.url}icon.svg`);
	await raw.evaluate(`(async () => { const b = await navigator.storageBuckets.open("web-disk"); await (await (await b.getDirectory()).getDirectoryHandle("images")).removeEntry(${JSON.stringify(tree)}, { recursive: true }); })()`);
	await raw.close();
}

/** The code of the problem that the page shows. */
async function problem(t: Tab): Promise<string> {
	await t.p.waitForFunction("document.body.dataset.view === 'problem' || bunix.session?.state === 'running'", null, { timeout: 120_000 });
	return `${await t.view()}: ${(await t.report()).log.slice(-8).join("\n")}`;
}

await main({
	start: { async run(x) {
		const { t, ids, id } = await first(x);
		await t.must("echo mine >/home/user/f; mkdir /usr/share/mine; echo x >/usr/share/mine/x; sync; nohup sleep 1000 >/dev/null 2>&1 &");
		await t.p.evaluate("bunix.session.sleep()");
		await t.p.goto(`${x.s.url}?m=${id}`);
		let r = await t.waitRunning();
		x.eq(r.how, "resumed", `the later visit (${JSON.stringify(r.why)})`);
		x.eq(await t.must("pgrep -x sleep >/dev/null && cat /home/user/f"), "mine", "the program and the file");
		x.eq(await t.must(IDS), ids, "the layers after a resume");
		await until(() => t.p.evaluate("bunix.session.machine.stats?.offline"), "the image and all layers are here");
		// From the disk, and without the site.
		await t.p.evaluate("bunix.session.powerOff()");
		await until(() => t.p.evaluate("['off', 'gone'].includes(bunix.session?.state)"), "Linux is off");
		x.s.down = true;
		await t.p.goto(`${x.s.url}?m=${id}`);
		r = await t.mayStartAnew("it was turned off before", 240_000);
		x.eq(r.how, "booted", "a start after a power off, with no site");
		x.eq(await t.must(`cat /home/user/f /usr/share/mine/x; ${IDS}`), `mine\nx\n${ids}`, "the files and the layers after a cold start");
	} },

	park: { async run(x) {
		const { t, ids } = await first(x);
		await t.must("echo parked >/run/layer-check");
		// The answer of the last order can still be on its way, and then the guest is not quiet.
		await until(() => t.p.evaluate("bunix.session.machine.park().then(() => true, () => false)"), "the guest stands still");
		x.eq(await t.p.evaluate("bunix.session.machine.state"), "parked", "the guest parked");
		await t.p.evaluate("bunix.session.wake()");
		x.eq(await t.must(`cat /run/layer-check; ${IDS}`), `parked\n${ids}`, "the memory and layer disks after wake");
	} },

	file: { async run(x) {
		const { t, ids, p } = await first(x), files: string[] = [];
		const sum = await t.must("head -c 3000000 /dev/urandom >/home/user/big; sync; sha256sum </home/user/big");
		await until(() => t.p.evaluate("bunix.session.machine.stats?.offline"), "the image and all layers are here");
		for (const kind of ["small", "whole"]) {
			await t.p.click("#m-save");
			await t.p.click(`#save-${kind}`);
			const [d] = await Promise.all([t.p.waitForEvent("download", { timeout: 120_000 }), t.p.click("#save-ok")]), to = `${x.dir}-${kind}.bunix`;
			await d.saveAs(to);
			await until(async () => (await t.p.textContent("#notice-text")) === words.download, "the notice after the save");
			const { about, sections } = await readEnvelope(await openAsBlob(to));
			x.eq([about.layers, sections.layers?.length ?? 0], [p.layers, kind === "whole" ? p.layers!.length : 0], `the file ${kind}`);
			x.note(`the file ${kind}: ${(statSync(to).size / 1e6).toFixed(1)} MB`);
			files.push(to);
		}
		for (const [i, file] of files.entries()) {
			await x.b.close();
			(x as { dir: string }).dir = `${x.dir}-${i}`;
			rmSync(x.dir, { recursive: true, force: true });
			await x.browser();
			const o = await x.tab(NO_PICKER);
			await o.waitView("setup");
			const pick = o.p.waitForEvent("filechooser", { timeout: 10_000 });
			await o.p.evaluate("void bunix.menu.do('open')");
			await (await pick).setFiles(file);
			await until(() => o.p.evaluate("document.getElementById('d-ask').open"), "the question");
			await o.p.click("#ask-yes");
			await o.waitRunning(240_000);
			x.eq(await o.must(`sha256sum </home/user/big; ${IDS}`), `${sum}\n${ids}`, `the files and the layers of ${file}`);
			rmSync(file);
		}
	} },

	setup: { async run(x) {
		const t = await open(x), p = x.s.main, [layered] = p.selections!.map((s) => s.features).sort((a, b) => a.length - b.length), more = p.features!.tools?.packages.length ? "tools" : undefined;
		await t.p.click("#setup-own");
		await until(() => page(t).then((n) => n !== "welcome"), "the first page");
		for (let n = 0; await page(t) !== "progress" && n < 8; n++) {
			if (await page(t) === "use" && layered!.includes("desktop")) await t.p.click("#use-desktop");
			if (await page(t) === "features") for (const id of [...layered!, more]) if (id && id !== "desktop" && !await t.p.evaluate(`document.getElementById("feature-${id}").checked`)) await t.p.click(`#feature-${id}`);
			await t.p.click("#setup button.main");
			await sleep(300);
		}
		await ready(x, t);
		const recipe = await t.p.evaluate("[bunix.record.features ?? [], bunix.record.name]") as [string[], string];
		x.note(`${recipe[1]}: ${recipe[0].join(", ")}`);
		await t.p.click("#setup button.main");
		await t.waitRunning();
		x.eq(await t.must("systemctl is-system-running || systemctl --failed --no-legend --plain"), "running", "systemd");
		x.eq(await t.must("dpkg --audit; apt-get check >/dev/null && echo good"), "good", "the packages");
		x.ok((await t.must(IDS)).length > 0, "the layers");
		await leave(x, t);
		await x.browser();
		const again = await open(x), seen = await again.waitRunning();
		x.eq(seen.how, "resumed", `the next visit: ${JSON.stringify(seen.why)}`);
	} },

	missing: { async run(x) {
		const { release, system, p } = plan(x), t = await x.tab(), top = p.layers!.at(-1)!;
		await t.waitView("setup");
		x.s.refuse = (path) => path.startsWith(`/c/${top}/`);
		await make(t, { release, system });
		// Linux never starts without it, and the user hears why nothing goes on.
		await until(() => t.p.evaluate("/isn't sending/.test(document.body.innerText)"), "the words about the site");
		x.eq(await t.p.evaluate("bunix.session.state"), "starting", "Linux waits");
		x.s.refuse = () => false;
		await t.waitRunning(240_000);
		x.eq((await t.must(IDS)).split("\n").length, p.layers!.length, "the layers when the site has them again");
	} },

	part: { async run(x) {
		const { t, ids, id, p } = await first(x), top = lastOf(x.s.release, p), part = x.s.release.parts[top]!, name = p.layered!.at(-1)!;
		x.ok(part.files.length > 3 && part.of?.length, "a layer of one program with more than three pieces");
		// What a person changes in a system: a file in the home, a setting, a program, and a database.
		const deb = (n: string) => `rm -rf /tmp/${n} && mkdir -p /tmp/${n}/DEBIAN /tmp/${n}/usr/bin && printf 'Package: ${n}\\nVersion: 1\\nArchitecture: all\\nMaintainer: x <x@x>\\nDescription: x\\n' >/tmp/${n}/DEBIAN/control && echo ${n} >/tmp/${n}/usr/bin/${n} && dpkg-deb -b /tmp/${n} /tmp/${n}.deb >/dev/null && dpkg -i /tmp/${n}.deb >/dev/null && sync`;
		const state = "cat /home/user/f /home/user/g /etc/sys /etc/lost /var/lib/mine/db 2>/dev/null; for p in kw-jq kw-vim tool-old tool-new; do dpkg-query -W -f '${Package} ${Status}\\n' $p 2>/dev/null; done; dpkg --audit; stat -c %Y /var/lib/dpkg/status";
		await t.must(`echo mine >/home/user/f; echo sys >/etc/sys; mkdir -p /var/lib/mine; echo 'db 1' >/var/lib/mine/db; chown user: /home/user/f; ${deb("tool-old")}`);
		const before = await t.must(state);
		x.match(before, /^mine\nsys\ndb 1\nkw-jq install ok installed\nkw-vim install ok installed\ntool-old install ok installed\n\d+$/);
		const list = "sha256sum </var/lib/dpkg/status | cut -d' ' -f1", all = await t.must(list), plain = await t.must("cat /usr/lib/kw-layer/plain");
		await until(() => t.p.evaluate("bunix.session.machine.stats?.saved"), "a save");
		await leave(x, t);
		await x.browser();
		// The browser has lost it, and the site gives only its first pieces.
		await forget(x, part.tree!);
		x.s.refuse = (path) => part.files.slice(2).some((f) => path === `/c/${top}/${f}`);
		const t0 = Date.now(), o = await x.tab(), asked = "document.getElementById('d-without').open";
		await until(() => o.p.evaluate("/^Some files of .* are missing in this browser. Getting them again: [\\d.]+ .?B of 5.2 MB/.test(document.getElementById('step-more').textContent)"), "what the page does first");
		await until(() => o.p.evaluate(asked), "the question");
		x.note(`the question comes after ${((Date.now() - t0) / 1000).toFixed(1)} s`);
		x.eq(await o.p.evaluate("[bunix.record.id, bunix.session.state, document.activeElement.id]"), [id, "starting", "without-again"], "Linux does not start, and the first button is to try again");
		x.match(await o.p.evaluate("document.getElementById('without-title').textContent"), new RegExp(`^${name}: some files are missing`, "i"));
		const said = await o.p.evaluate("document.getElementById('without-text').textContent") as string;
		x.ok(p.layered!.every((id) => said.toLowerCase().includes(id)), `the question names each program that is not there then: ${said}`);
		await o.p.keyboard.press("Escape");
		x.ok(await o.p.evaluate(asked), "Escape is no answer");
		await o.p.click("#without-again");
		x.ok(!await o.p.evaluate(asked), "it tries again");
		await until(() => o.p.evaluate(asked), "the same question");
		await o.p.click("#without-start");
		await o.mayStartAnew("the user chose the plain system");
		x.eq(await o.p.evaluate("bunix.session.without"), p.layered, "what the start leaves out: all layers, because they share files");
		const bar = () => o.p.evaluate("document.getElementById('without').checkVisibility() && document.getElementById('without-now').textContent");
		x.match(String(await bar()), /^Started without .*Only your home folder is saved\.$/);
		// The disks that Linux has are whole, but the system is not: the page offers no copy of all of it, and promises no start without internet.
		await until(() => o.p.evaluate("((i) => i && i.chunks === i.total)(bunix.session.machine.stats?.image)"), "the image and the other layers");
		await o.p.evaluate("void bunix.menu.do('save')");
		await until(() => o.p.evaluate("document.getElementById('d-save').open"), "the question what to save");
		x.eq(await o.p.evaluate("[...['save-whole', 'save-small'].flatMap((id) => { const i = document.getElementById(id); return [i.disabled, i.checked]; }), document.getElementById('save-ok').disabled, document.body.dataset.offline]"), [true, false, false, true, false, "not-yet"], "the choices of a copy, and the promise");
		await o.p.keyboard.press("Escape");
		x.match(await o.must(`${state}; ls /usr/lib/kw-layer/id-* | wc -l; [ -e /usr/lib/kw-layer/padding ] && echo half || echo none`), new RegExp(`^mine\\n\\d+\\n0\\nnone$`), "the home, and else a new Linux");
		x.eq([await o.must(list), await o.must("apt-get check >/dev/null && echo good")], [plain, "good"], "the packages, and their versions, are those of the image");
		await o.type("pwd; cat f; echo later >g; echo w$((40+2))");
		x.match(await o.waitText(/\nw42\s/), /\/home\/user\nmine\n/, "the console is in the home of the user");
		await o.must(`echo lost >/etc/lost; echo other >/etc/sys; mkdir -p /var/lib/mine; echo 'db 2' >/var/lib/mine/db; ${deb("tool-new")}`);
		x.match(await o.must(state), /^mine\nlater\nother\nlost\ndb 2\ntool-new install ok installed\n\d+$/);
		// Another notice does not take the line away, and a closing tab asks.
		await o.p.evaluate("document.getElementById('notice').hidden = true");
		x.ok(await bar(), "the line stays");
		let asks = 0;
		(o.p as unknown as { on(e: "dialog", f: (d: { type(): string; accept(): Promise<void> }) => void): void }).on("dialog", (d) => { if (d.type() === "beforeunload") asks++; void d.accept().catch(() => {}); });
		await Promise.all([o.p.waitForEvent("close", { timeout: 30_000 }), o.p.close({ runBeforeUnload: true })]);
		x.eq(asks, 1, "the browser asks before the tab closes");
		await x.b.close();
		// The site has it again, and all is as it was before.
		x.s.refuse = () => false;
		await x.browser();
		const back = await x.tab();
		await back.mayStartAnew("the start before it was the plain system");
		x.eq(await back.p.evaluate("[bunix.session.without, document.getElementById('without').hidden]"), [[], true], "Linux with all");
		x.eq(await back.must(IDS), ids, "all layers, and no safe mode");
		x.eq(await back.must(list), all, "the list of the packages is the one of before");
		x.eq(await back.must(state), before.replace("mine\n", "mine\nlater\n"), "the settings, the programs and the database of before, and both files of the home");
	} },

	real: { async run(x) {
		const site = x.s.release, system = site.system, chosen = site.systems[system]!.selections!.filter((s) => s.features.includes("browser")).sort((a, b) => a.features.length - b.features.length)[0]!;
		const release = withSelection(site, system, chosen), p = release.systems[system]!, lost = p.layers!.find((d) => release.parts[d]!.of?.includes("browser"))!, part = release.parts[lost]!;
		const t = await x.tab(NO_PICKER), about = "dpkg-query -W -f '${Package} ${Status}\\n' firefox-esr icewm 2>/dev/null | grep ' installed$'; ls /usr/bin/firefox-esr 2>/dev/null; dpkg --audit; apt-get check >/dev/null && echo good";
		await t.waitView("setup");
		await make(t, { release, system });
		await t.waitRunning(240_000);
		const all = await t.must(about);
		x.match(all, /^firefox-esr install ok installed\nicewm install ok installed\n\/usr\/bin\/firefox-esr\ngood$/);
		await t.must("echo mine >/home/user/f; chown user: /home/user/f; sync");
		await until(() => t.p.evaluate("bunix.session.machine.stats?.offline"), "the image and all layers are here");
		await leave(x, t);
		await x.browser();
		await forget(x, part.tree!);
		x.s.refuse = (path) => part.files.slice(2).some((f) => path === `/c/${lost}/${f}`);
		const o = await x.tab();
		await until(() => o.p.evaluate("document.getElementById('d-without').open"), "the question");
		const [title, text] = await o.p.evaluate("['without-title', 'without-text'].map((id) => document.getElementById(id).textContent)") as string[];
		x.match(title!, /^Web browser: some files are missing/);
		x.match(text!, /without Web browser and Desktop\./);
		await o.p.click("#without-start");
		await o.mayStartAnew("the user chose the plain system");
		x.eq(await o.must(`cat /home/user/f; ${about}; ls /usr/lib/kw-layer 2>/dev/null | wc -l`), "mine\ngood\n0", "the home, and a plain Linux whose packages are whole");
		x.eq(await o.p.evaluate("[bunix.session.without, document.getElementById('m-desktop').hidden]"), [chosen.features, true], "the page offers no desktop");
		x.match(await o.p.evaluate("document.getElementById('without-now').textContent"), /^Started without Web browser and Desktop\. Only your home folder is saved\.$/);
		await o.must("echo later >/home/user/g; chown user: /home/user/g; sync");
		await Promise.all([o.p.waitForEvent("close", { timeout: 30_000 }), o.p.close({ runBeforeUnload: true })]);
		await x.b.close();
		x.s.refuse = () => false;
		await x.browser();
		const back = await x.tab();
		await back.mayStartAnew("the start before it was the plain system");
		x.eq(await back.must(`cat /home/user/f /home/user/g; ${about}`), `mine\nlater\n${all}`, "all programs are back, and both files");
	} },

	skip: { async run(x) {
		const { p, release } = plan(x), top = lastOf(release, p), name = p.layered!.at(-1)!, all = [...p.layered!], t = await x.tab();
		await t.waitView("setup");
		x.s.refuse = (path) => path.startsWith(`/c/${top}/`);
		await t.p.evaluate(`void bunix.setup.install(bunix.newest, { format: 1, system: ${JSON.stringify(plan(x).system)}, features: ${JSON.stringify(all)}, settings: { name: "", title: "", language: "en-US", keyboard: "us", zone: "Etc/UTC", memoryMiB: null, diskGiB: null } })`);
		await until(() => t.p.evaluate("document.querySelectorAll('.trouble:not([hidden]) button').length === 2"), "the question", 400_000);
		x.match(await t.p.evaluate("document.querySelector('.trouble:not([hidden])').innerText"), new RegExp(`Continue without "?${name}`, "i"));
		await t.p.evaluate("document.querySelectorAll('.trouble:not([hidden]) button')[1].click()");
		await ready(x, t);
		x.match(await t.p.evaluate("document.getElementById('setup').innerText"), new RegExp(`Left out: ${name}`, "i"));
		await t.p.click("#setup button.main");
		await t.waitRunning();
		x.eq(await t.p.evaluate("[bunix.record.features, bunix.session.system.layered]"), [all.slice(0, -1), all.slice(0, -1)], "the record, and the plan");
		x.ok(!(await t.must(IDS)).includes(name), "nothing of it");
	} },

	clean: { async run(x) {
		const { t, p, system } = await first(x), site = x.s.release, small = site.systems[system]!.selections!.find((s) => s.layers.length === 1)!, id = await t.p.evaluate("bunix.record.id");
		await leave(x, t);
		await x.browser();
		const o = await x.tab();
		await o.p.goto(`${x.s.url}?new`);
		await o.waitFor("!!globalThis.bunix?.newest");
		await make(o, { release: withSelection(site, system, small), system });
		await o.waitRunning(240_000);
		x.eq(await o.p.evaluate(`navigator.locks.request("bunix-machine-" + ${JSON.stringify(id)}, () => bunix.removeMachine(${JSON.stringify(id)})).then(() => bunix.machines.list()).then((l) => l.length)`), 1, "one machine is left");
		await o.p.evaluate(`bunix.newest = ${JSON.stringify(x.s.release)}; void 0`);
		const stores = () => o.p.evaluate("(async () => { const b = await navigator.storageBuckets.open('web-disk'); return Array.fromAsync((await (await b.getDirectory()).getDirectoryHandle('images')).keys()); })()") as Promise<string[]>;
		const [keep, drop] = [small.layers[0]!, lastOf(x.s.release, p)].map((d) => x.s.release.parts[d]!.tree!);
		x.ok((await stores()).includes(drop!), "it was on the drive");
		await until(() => o.p.evaluate("bunix.clean().then((x) => !!x)"), "the clean-up");
		const left = await stores();
		x.eq([left.includes(keep!), left.includes(drop!)], [true, false], "the layers after the clean-up");
		x.eq(await o.must("cat /usr/lib/kw-layer/id-10"), "jq", "the machine that is left");
	} },

	other: { async run(x) {
		const { t, id, system } = await first(x);
		await t.must("echo mine >/home/user/f; sync");
		await t.p.evaluate("bunix.session.powerOff()");
		await until(() => t.p.evaluate("['off', 'gone'].includes(bunix.session?.state)"), "Linux is off");
		// The same image, but the plain one: as a fault of the page would give it.
		await t.p.evaluate(async ([id, release]) => {
			const { machines } = (globalThis as never as { bunix: { machines: { get(id: string): Promise<object>; tryRelease(r: object, n: object): Promise<object> } } }).bunix;
			await machines.tryRelease(await machines.get(id), release);
		}, [id, withSelection(x.s.release, system, null)] as const);
		await t.p.goto(`${x.s.url}?m=${id}`);
		await t.p.waitForFunction("document.body.dataset.view === 'problem' || bunix.session?.state === 'running'", null, { timeout: 240_000 });
		// Refused, or back on the release that worked: never an empty Linux.
		if (await t.view() !== "problem") x.eq(await t.must("cat /home/user/f; ls /usr/lib/kw-layer/id-* | wc -l"), `mine\n${plan(x).p.layers!.length}`, "the machine is on its own layers");
		else x.match(await problem(t), /disk-other/, "the disk is refused");
	} },
});
