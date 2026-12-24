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
//   missing  without one of its layers Linux does not start, the page says why, and it goes on when the layer comes
//   other    a disk never starts on other layers, or on none

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { mkdirSync, mkdtempSync, openAsBlob, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { readEnvelope } from "../src/envelope.ts";
import { words } from "../src/words.ts";
import type { Release, System } from "../src/release.ts";
import { selectionFor, withSelection } from "../systems/layers.ts";
import { packages } from "../systems.ts";
import { main, type Bench } from "./case.ts";
import { leave, open, page, ready } from "./setup-steps.ts";
import { sleep, type Tab } from "./site.ts";

/** Make a private test package with two marker files and no guest packages. */
function fixture(at: string): void {
	const p = packages()[0]!, dir = join(at, "layers", p.id), system = join(at, "system");
	mkdirSync(dir, { recursive: true });
	mkdirSync(system);
	const { guest: _guest, disks: _disks, cmdline: _cmdline, agent: _agent, ...own } = p.system;
	const put = (file: string, value: unknown) => writeFileSync(file, JSON.stringify(value));
	put(join(system, "system.json"), { format: 1, id: p.id, image: p.image, kernel: p.kernel, ...own });
	const features: Record<string, object> = {}, layers = [];
	for (const [id, number] of [["lower", "10"], ["upper", "20"]] as const) {
		const name = "kwlayer-" + number, file = join(dir, id + ".erofs"), tree = mkdtempSync(join(at, "tree-"));
		const marker = "/usr/lib/kw-layer/id-" + number;
		try {
			mkdirSync(join(tree, "usr/lib/kw-layer"), { recursive: true });
			writeFileSync(join(tree, marker), id + "\n");
			execFileSync("mkfs.erofs", ["-T", "0", "-L", name, file, tree], { stdio: "ignore" });
		} finally {
			rmSync(tree, { recursive: true, force: true });
		}
		features[id] = { group: "daily", needs: id === "upper" ? ["lower"] : [], packages: [], check: ["cat", marker] };
		layers.push({ name: id, sha256: createHash("sha256").update(readFileSync(file)).digest("hex") });
		put(join(dir, id + ".json"), { schema: "podos-selection-1", system: p.id, base: p.root.sha256, features: Object.keys(features), layers });
	}
	put(join(system, "features.json"), features);
}

if (process.argv[2] === "--make") {
	if (!process.argv[3]) throw new Error("give an empty fixture directory");
	fixture(process.argv[3]);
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
		disks: ["lower", "upper"].map((id) => ({ kind: "file", path: join(at, "layers", p.id, id + ".erofs"), readOnly: true })),
	};
	let vm = await sdk.createKernel(options);
	try {
		const ready = await vm.exec("/bin/sh", ["-c", "echo saved >/tmp/layer-check"], { timeout: 60_000 });
		if (ready.exitCode !== 0) throw new Error("the guest could not write the snapshot marker");
		const restore = await vm.snapshot({ stop: true, dropCaches: true });
		await vm.exited;
		vm = await sdk.createKernel({ ...options, restore });
		const result = await vm.exec("/bin/cat", ["/tmp/layer-check", "/usr/lib/kw-layer/id-10", "/usr/lib/kw-layer/id-20"], { timeout: 60_000 });
		if (result.exitCode !== 0 || result.stdout.trim() !== "saved\nlower\nupper") throw new Error("the guest did not restore all three marker files");
		console.log("The restored guest read its saved file and both layers.");
	} finally {
		vm.stop({ reason: "fixture complete" });
		await vm.exited;
	}
	process.exit(0);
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
		r = await t.waitRunning(240_000);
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
		const t = await open(x), p = x.s.main, [layered] = p.selections!.map((s) => s.features).sort((a, b) => a.length - b.length), more = Object.keys(p.features!).find((id) => p.features![id]!.packages.length && !p.selections!.some((s) => s.features.includes(id)));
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
		if (await t.view() !== "problem") x.eq(await t.must("cat /home/user/f; ls /usr/lib/kw-layer | wc -l"), `mine\n${plan(x).p.layers!.length}`, "the machine is on its own layers");
		else x.match(await problem(t), /disk-other/, "the disk is refused");
	} },
});
