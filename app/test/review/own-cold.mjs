// SPDX-License-Identifier: 0BSD
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { buildSync } from "esbuild";
import { picture } from "../setup-steps.ts";
import { ownRelease } from "../../src/setup/own.ts";
import { PLAIN } from "../../src/setup/recipe.ts";
import { newSetup } from "../../src/setup/state.ts";
import { readFile as readGuestFile } from "../fsck.ts";
import { main } from "../case.ts";
import { Tab } from "../site.ts";

// Start at the maker's checked output. The normal storage worker writes the volumes.
async function startSetup(x, tab) {
	const dir = process.env.REVIEW_VOLUMES;
	const info = JSON.parse(readFileSync(join(dir, "result.json"), "utf8"));
	await tab.p.evaluate(() => {
		const input = document.createElement("input");
		input.type = "file";
		input.multiple = true;
		input.id = "review-files";
		document.body.append(input);
	});
	await tab.p.setInputFiles("#review-files", info.layers.map((_, i) => join(dir, String(i))));
	const volumes = await tab.p.evaluate(async layers => {
		const root = await (await navigator.storageBuckets.open("web-disk")).getDirectory();
		const imports = await root.getDirectoryHandle("imports", { create: true });
		const place = crypto.randomUUID();
		const staging = await imports.getDirectoryHandle(place, { create: true });
		const files = [...document.getElementById("review-files").files];
		const worker = new Worker(new URL("files-worker.js", bunix.base), { type: "module" });
		try {
			for (const [i, file] of files.entries()) {
				const dest = await staging.getFileHandle(String(i), { create: true });
				await file.stream().pipeTo(await dest.createWritable());
			}
			const r = bunix.newest, digest = r.systems[r.system].runtime;
			const codec = await bunix.content.bytes({ ...r.parts[digest], digest }, "codec.wasm");
			return await new Promise((resolve, reject) => {
				worker.onerror = e => reject(new Error(e.message));
				worker.onmessage = ({ data }) => {
					if (data.t === "done") resolve(data.answer);
					if (data.t === "error") reject(new Error(JSON.stringify(data.error)));
				};
				worker.postMessage({ t: "volumes", place, volumes: layers, codec });
			});
		} finally {
			worker.terminate();
			await imports.removeEntry(place, { recursive: true });
		}
	}, info.layers);
	x.eq(volumes.map(v => v.digest), info.layers.map(v => v.sha256), "stored maker output");
	const site = x.s.release, system = site.system;
	const release = ownRelease(volumes, info, system, site);
	const setup = newSetup({ format: 1, system, features: [], settings: PLAIN }, true);
	const id = await tab.p.evaluate(async o => {
		const record = await bunix.machines.create(o);
		void bunix.open(record).catch(e => { globalThis.reviewError = String(e); });
		return record.id;
	}, { system, release, setup, own: info.id, title: info.title });
	return { id, volumes };
}

async function imported(x, tab) {
	const { id, volumes } = await startSetup(x, tab);
	await tab.waitFor("globalThis.reviewError || document.body.dataset.view === 'problem' || document.getElementById('setup').dataset.page === 'ready'", 180_000);
	x.eq(await tab.p.evaluate("globalThis.reviewError ?? document.getElementById('setup').dataset.page"), "ready", "imported Linux finished setup");
	await tab.p.click("#setup button.main");
	await tab.waitRunning();
	return { id, volumes };
}

// Check the on-disk files before and after exporting a stopped machine.
async function diskSnapshot(tab, id) {
	return tab.p.evaluate(async id => {
		const root = await (await navigator.storageBuckets.open("web-disk")).getDirectory();
		const machines = await root.getDirectoryHandle("machines-2"), machine = await machines.getDirectoryHandle(id);
		const files = [];
		const visit = async (dir, path) => {
			for await (const [name, entry] of dir.entries()) {
				const key = path + name;
				if (entry.kind === "directory") {
					files.push(key + "/");
					await visit(entry, key + "/");
				} else {
					const file = await entry.getFile(), hashes = [];
					for (let i = 0; i < file.size; i += 1 << 20) {
						const digest = await crypto.subtle.digest("SHA-256", await file.slice(i, i + (1 << 20)).arrayBuffer());
						hashes.push(new Uint8Array(digest).toHex());
					}
					files.push([key, file.size, ...hashes].join(" "));
				}
			}
		};
		await visit(await machine.getDirectoryHandle("disks"), "");
		return { files: files.sort(), imports: (await Array.fromAsync((await root.getDirectoryHandle("imports")).keys())).sort() };
	}, id);
}

// Save closed files in a separate test directory so recovery can use a new browser process.
async function change(raw, tree, mode) {
	return raw.evaluate(async ({ tree, mode }) => {
		const root = await (await navigator.storageBuckets.open("web-disk")).getDirectory();
		const images = await root.getDirectoryHandle("images");
		const copy = await root.getDirectoryHandle("review-cold-copy", { create: true });
		const dir = await images.getDirectoryHandle(tree, { create: mode === "restore" });
		const [from, to] = mode === "restore" ? [copy, dir] : [dir, copy];
		for await (const [name, file] of from.entries()) {
			const dest = await to.getFileHandle(name, { create: true });
			const source = await file.getFile();
			await source.stream().pipeTo(await dest.createWritable());
			const hash = async f => new Uint8Array(await crypto.subtle.digest("SHA-256", await f.arrayBuffer()));
			const want = await hash(source), got = await hash(await dest.getFile());
			if (!got.every((v, i) => v === want[i])) throw new Error(`copy differs for ${name}`);
		}
		if (mode === "restore") {
			await root.removeEntry("review-cold-copy", { recursive: true });
			return;
		}
		const data = await dir.getFileHandle("chunks"), file = await data.getFile(), size = file.size;
		if (!size || !(await (await dir.getFileHandle("index")).getFile()).size) throw new Error("empty control store");
		if (mode === "missing") {
			await images.removeEntry(tree, { recursive: true });
			if (await Array.fromAsync(images.keys()).then(names => names.includes(tree))) throw new Error("store stayed");
		} else {
			const first = new Uint8Array(await file.slice(0, 1).arrayBuffer())[0];
			const out = await data.createWritable({ keepExistingData: true });
			await out.write(Uint8Array.of(first ^ 1));
			await out.close();
			const read = await data.getFile();
			if (read.size !== size || new Uint8Array(await read.slice(0, 1).arrayBuffer())[0] !== (first ^ 1)) throw new Error("damage did not persist");
		}
		return size;
	}, { tree, mode });
}

const pageState = tab => tab.p.evaluate(() => ({
	state: globalThis.bunix?.session?.state ?? null,
	view: document.body.dataset.view,
	dialog: document.querySelector("dialog[open]")?.id ?? null,
	words: (document.querySelector("dialog[open]") ?? document.body).innerText.slice(0, 1800),
	log: globalThis.bunix?.log?.slice(-8),
}));

async function probe(tab) {
	return tab.p.evaluate(async () => {
		const m = bunix.session?.machine;
		if (!m) return { error: "no machine" };
		let timer;
		try {
			const answer = m.ready.then(() => m.exec({
				file: "/bin/sh", args: ["-c", "id -u && cat /etc/os-release && sha256sum ~/review-cold"],
				user: "user", timeout: 10_000,
			}));
			return await Promise.race([answer, new Promise(resolve => {
				timer = setTimeout(() => resolve({ error: "no guest answer within 30 seconds" }), 30_000);
			})]);
		} catch (e) {
			return { error: String(e) };
		} finally {
			clearTimeout(timer);
		}
	});
}

async function cold(x, mode, choose = false) {
	const a = await x.tab();
	await a.waitView("setup");
	const { id, volumes } = await imported(x, a), privateVolume = volumes[1] ?? volumes[0];
	x.ok(privateVolume?.tree && !x.s.release.parts[privateVolume.digest], "the site has no copy of this volume");
	const check = "sha256sum ~/review-cold";
	x.eq(await a.must("id -u", "user"), "1000", "ordinary guest user");
	const sum = await a.must(`head -c 8192 /dev/urandom > ~/review-cold && sync && ${check}`, "user");
	x.match(sum, /^[a-f0-9]{64}\s/);
	await a.p.evaluate("bunix.session.powerOff()");
	await a.waitFor("['off', 'gone'].includes(bunix.session?.state)");
	await a.p.close();
	const inspect = async () => {
		const raw = await x.b.ctx.newPage();
		await raw.goto(new URL("config.json", x.s.url).href);
		return raw;
	};
	const raw = await inspect();
	const size = await change(raw, privateVolume.tree, mode);
	await raw.close();
	const address = { url: `${x.s.url}?m=${id}` }, at = Date.now();
	const b = await Tab.open(x.b, address);
	let outcome, offered = false, readHome = false;
	try {
		const end = "document.querySelector('dialog[open]') || document.body.dataset.view === 'problem' || globalThis.bunix?.session?.state === 'running'";
		await b.waitFor(end, 120_000).catch(() => {});
		outcome = await pageState(b);
		x.note(`${mode}, ${size} stored bytes, ${Date.now() - at} ms before any click: ${JSON.stringify(outcome)}`);
		if (choose && outcome.dialog === "d-without") {
			offered = true;
			await b.p.click("#without-start");
			await b.waitFor("document.body.dataset.view === 'problem' || globalThis.bunix?.session?.state === 'running' || document.querySelector('#d-without[open]')", 90_000).catch(() => {});
			const next = await pageState(b);
			x.note(`After selecting Start without saving: ${JSON.stringify(next)}`);
			if (next.state === "running") {
				const result = await probe(b);
				readHome = result.exitCode === 0 && result.stdout.startsWith("1000\n") && result.stdout.includes(sum);
				x.note(`Fallback guest probe: ${JSON.stringify(result)}. User marker matches: ${readHome}.`);
			}
		}
		if (outcome.state === "running") {
			const result = await probe(b);
			x.note(`Guest probe: ${JSON.stringify(result)}. Marker matches: ${result.stdout?.includes(sum) ?? false}.`);
			x.note(`After the probe: ${JSON.stringify(await pageState(b))}`);
		}
	} finally {
		x.b.kill("browser");
		await x.b.gone();
		await x.browser();
		const restore = await inspect();
		await change(restore, privateVolume.tree, "restore");
		await restore.close();
	}
	const back = await Tab.open(x.b, address);
	const seen = await back.mayStartAnew("the guest was powered off before the volume was changed", 180_000);
	x.eq(seen.how, "booted", "restored machine cold-booted");
	x.eq(await back.p.evaluate("bunix.record.id"), id, "original machine");
	x.eq(await back.must(check, "user"), sum, "flushed user file after restoring the exact volume");
	x.eq(await back.p.evaluate("[bunix.session.system.image, ...(bunix.session.system.layers ?? [])]"), volumes.map(v => v.digest), "original volume order");
	x.note(`Restored ${privateVolume.digest}. The user's 8192 bytes matched.`);
	x.ok(outcome.state !== "running", "a guest needs every private system volume before automatic start");
	x.ok(outcome.view === "problem" || outcome.dialog !== null, "the page gave a refusal or an explicit choice within 120 seconds");
	x.match(outcome.words, mode === "missing" ? /missing/i : /damaged/i, "the page named the volume fault");
	x.match(outcome.words, /whole copy/i, "the page explained how to repair the system");
	if (offered) x.ok(readHome, "the offered fallback opens the ordinary user's saved home");
}

async function checkExport(x, tab, id, sum) {
	const panel = tab.p.locator("dialog[open]");
	const beforeExport = await diskSnapshot(tab, id);
	const file = tab.p.waitForEvent("download", { timeout: 120_000 });
	await panel.getByRole("button", { name: "Save my data disk" }).click();
	const dir = join(x.dir, "export");
	mkdirSync(dir);
	const archive = join(dir, "export.tar");
	await (await file).saveAs(archive);
	x.eq(execFileSync("tar", ["-tf", archive], { encoding: "utf8" }).trim(), "data.img", "one data disk in the archive");
	execFileSync("tar", ["-xf", archive, "-C", dir, "data.img"], { timeout: 60_000 });
	const bytes = readGuestFile(join(dir, "data.img"), "/home/user/after-backup");
	x.eq(bytes.length, 8192, "exported file size");
	x.eq(createHash("sha256").update(bytes).digest("hex"), sum.split(" ")[0], "exported user bytes");
	x.eq(await diskSnapshot(tab, id), beforeExport, "export preserved the source bytes and removed its temporary directory");
	x.note("GNU tar extracted data.img. An ext4 reader read the current 8192-byte user file before any repair.");
}

// Call the component under the same lock as startup to test it without the page hook.
async function openRecoveryDialog(tab, id) {
	return tab.p.evaluate(async id => {
		const { checkOwnStart, lockName } = await import("/review-dialog.js");
		const record = await bunix.machines.get(id), release = await bunix.machines.release(id);
		globalThis.reviewDone = navigator.locks.request(lockName(id), () =>
			checkOwnStart(bunix, record, release, new AbortController().signal));
	}, id);
}

async function unfinishedDisk(x, publicPage = false) {
	const tab = await x.tab();
	await tab.waitView("setup");
	await tab.p.evaluate(() => {
		const change = bunix.machines.change.bind(bunix.machines);
		bunix.machines.change = (...args) => {
			if (args[1].setup?.state === "saving") {
				globalThis.reviewCut = true;
				return new Promise(() => {});
			}
			return change(...args);
		};
	});
	const { id, volumes } = await startSetup(x, tab);
	await tab.waitFor("globalThis.reviewCut", 180_000);
	const sum = await tab.must("head -c 8192 /dev/urandom > ~/after-backup && sync && sha256sum ~/after-backup", "user");
	x.ok(await tab.p.evaluate("bunix.session.machine.sync()"), "the guest disk was flushed");
	x.b.kill("browser");
	await x.b.gone();
	await x.browser();
	const back = await Tab.open(x.b, { url: x.s.url + "?new" }, "delete globalThis.showDirectoryPicker");
	await back.waitView("setup");
	await change(back.p, volumes[0].tree, "missing");
	x.eq(await back.p.evaluate(async id => (await bunix.machines.get(id)).state, id), "making", "setup did not finish");
	if (publicPage) await back.p.goto(x.s.url + "?m=" + id);
	else await openRecoveryDialog(back, id);
	const panel = back.p.getByRole("dialog", { name: /repair/i });
	await panel.waitFor({ timeout: 20_000 });
	x.eq(await panel.getByRole("button", { name: "Save my data disk" }).count(), 1, "offer the existing disk during setup");
	await checkExport(x, back, id, sum);
}

/** Repair a private volume from a backup that predates the user's file. */
async function repairFromBackup(x, pageFault, { openDialog = false, saveData = false } = {}) {
	const tab = await x.tab("delete globalThis.showDirectoryPicker");
	await tab.waitView("setup");
	const { id, volumes } = await imported(x, tab);
	await tab.waitFor("bunix.session.machine.stats?.offline");
	await tab.p.click("#m-save");
	await tab.p.click("#save-whole");
	const download = tab.p.waitForEvent("download", { timeout: 120_000 });
	await tab.p.click("#save-ok");
	const backup = join(x.dir, "before.bunix");
	await (await download).saveAs(backup);
	const sum = await tab.must("head -c 8192 /dev/urandom > ~/after-backup && sync && sha256sum ~/after-backup", "user");
	const parts = await tab.p.evaluate(async () => {
		const { release, system } = bunix.session;
		const named = d => ({ ...release.parts[d], digest: d });
		const codec = await bunix.content.bytes(named(system.runtime), "codec.wasm");
		return { worker: new URL("files-worker.js", bunix.base).href, base: [system.image, ...(system.layers ?? [])].map(named), codec: Array.from(new Uint8Array(codec)) };
	});
	await tab.p.evaluate("bunix.session.powerOff()");
	await tab.waitFor("['off', 'gone'].includes(bunix.session?.state)");
	await tab.p.close();
	const raw = await x.b.ctx.newPage();
	await raw.goto(new URL("config.json", x.s.url).href);
	const damaged = volumes.length > 1 ? 1 : 0;
	x.ok(parts.base[damaged].own, "the damaged volume has no copy on the site");
	await change(raw, volumes[damaged].tree, pageFault ?? "damaged");
	const address = { url: `${x.s.url}?m=${id}` };
	let back;
	if (pageFault) {
		await raw.close();
		x.s.forget();
		if (openDialog) {
			// The page owner supplies the startup call. Test the dialog separately from that entry point.
			back = await Tab.open(x.b, { url: x.s.url + "?new" }, "delete globalThis.showDirectoryPicker");
			await back.waitView("setup");
			await openRecoveryDialog(back, id);
		} else back = await Tab.open(x.b, address, saveData ? "delete globalThis.showDirectoryPicker" : "");
		try {
			await back.waitFor("document.querySelector('dialog[open]') || document.body.dataset.view === 'problem' || globalThis.bunix?.session?.state === 'running'");
		} finally {
			if (!openDialog) await picture(back, "own-" + pageFault + "-startup");
		}
		const state = await pageState(back);
		x.ok(state.state !== "running", "repair must be available before the guest starts");
		const reason = pageFault === "missing" ? /missing|can.t find|couldn.t find|not found/i : /damaged|corrupt|unreadable|couldn.t read/i;
		x.match(state.words, reason, "explain the failed read");
		x.match(state.words, damaged ? /layer|volume/i : /base|volume|system image/i, "identify the damaged system volume");
		x.eq(x.s.asked.filter(path => path.startsWith(`/c/${volumes[damaged].digest}/`)), [], "no site request for private content");
		const panel = state.dialog !== null ? back.p.locator("dialog[open]") : back.p;
		const action = panel.getByRole("button", { name: /repair|choose.*copy|open.*copy|restore.*copy/i });
		const choose = async file => {
			const [picker] = await Promise.all([back.p.waitForEvent("filechooser"), action.click()]);
			await picker.setFiles(file);
		};
		if (openDialog) await picture(back, "own-" + pageFault);
		if (saveData) await checkExport(x, back, id, sum);
		if (openDialog || saveData) {
			await choose({ name: "incomplete.bunix", mimeType: "application/octet-stream", buffer: Buffer.from("incomplete") });
			await back.p.getByRole("status").filter({ hasText: /copy is damaged/i }).waitFor();
		}
		await choose(backup);
		if (openDialog) {
			await back.p.evaluate("reviewDone");
			await back.p.close();
			back = await Tab.open(x.b, address);
		}
	} else {
		await raw.evaluate(() => {
			const input = document.createElement("input");
			input.type = "file";
			document.body.append(input);
		});
		await raw.setInputFiles("input[type=file]", backup);
		const result = await raw.evaluate(async ({ worker, base, codec }) => {
			const file = document.querySelector("input[type=file]").files[0];
			const issue = t => new Promise((resolve, reject) => {
				const w = new Worker(worker, { type: "module" });
				w.onerror = e => { w.terminate(); reject(new Error(e.message)); };
				w.onmessage = ({ data }) => {
					if (data.t === "progress") return;
					w.terminate();
					if (data.t === "error") reject(new Error(data.error.detail));
					else resolve(data.answer);
				};
				w.postMessage({ t, base, codec: Uint8Array.from(codec).buffer, file });
			});
			return [await issue("check-own"), await issue("repair-own"), await issue("check-own")];
		}, parts);
		x.eq(result, [{ index: damaged, digest: volumes[damaged].digest, reason: "damaged" }, true, null], "repaired the named volume");
		await raw.close();
		back = await Tab.open(x.b, address);
	}
	const seen = await back.mayStartAnew("the guest was powered off before the repair");
	x.eq(seen.how, "booted", "the repaired machine started from disk");
	x.eq(await back.p.evaluate("bunix.record.id"), id, "original machine");
	x.eq(await back.must("sha256sum ~/after-backup", "user"), sum, "the user file made after the backup survived");
	x.note("The original guest read all 8192 bytes that were written after the whole backup.");
}

const dialogSite = { first(_req, res, path) {
	if (path !== "/review-dialog.js") return false;
	const module = buildSync({
		stdin: { contents: 'export { checkOwnStart } from "./app/src/setup/own-page.ts"; export { lockName } from "./app/src/machines.ts";', resolveDir: process.cwd() },
		bundle: true, platform: "browser", format: "esm", write: false,
	}).outputFiles[0].contents;
	res.writeHead(200, { "Content-Type": "text/javascript" }).end(module);
	return true;
} };

// Check the words for the worker result. own-volumes uses a real busy store.
async function incompleteDialog(x) {
	const tab = await x.tab();
	await tab.waitView("setup");
	await tab.p.evaluate(async () => {
		const { checkOwnStart, lockName } = await import("/review-dialog.js");
		const release = structuredClone(bunix.newest), system = release.system;
		const image = release.systems[system].image;
		release.parts[image].own = true;
		const record = { id: "b".repeat(32), system, own: "debian", title: "My Linux" };
		const content = { bytes: async () => new ArrayBuffer(0), hold: async () => ({ index: 0, digest: image, reason: "incomplete" }) };
		const stop = new AbortController();
		globalThis.closeReview = () => stop.abort();
		globalThis.reviewDone = navigator.locks.request(lockName(record.id), () =>
			checkOwnStart({ base: bunix.base, content }, record, release, stop.signal)
				.catch(e => { if (e !== stop.signal.reason) throw e; }));
	});
	const panel = tab.p.getByRole("dialog", { name: "Repair My Linux" });
	await panel.waitFor();
	x.match(await panel.innerText(), /base system image passed the check.*close other tabs.*free space.*reload/is);
	await picture(tab, "own-incomplete");
	await tab.p.evaluate(async () => { closeReview(); await reviewDone; });
	x.eq(await panel.count(), 0, "the dialog closed when the claim ended");
}

// Setup can leave a disk pointer before its first disk is complete.
async function unfinishedExport(x) {
	const tab = await x.tab("delete globalThis.showDirectoryPicker");
	await tab.waitView("setup");
	await tab.p.evaluate(async () => {
		const { checkOwnStart, lockName } = await import("/review-dialog.js");
		const release = structuredClone(bunix.newest), system = release.system;
		const part = release.parts[release.systems[system].image];
		part.own = true;
		part.tree = "e".repeat(64);
		const record = { id: "b".repeat(32), system, own: "debian", title: "My Linux" };
		const root = await (await navigator.storageBuckets.open("web-disk")).getDirectory();
		await root.getDirectoryHandle("imports", { create: true });
		let dir = root;
		for (const name of ["machines-2", record.id, "disks", "main"]) dir = await dir.getDirectoryHandle(name, { create: true });
		await dir.getFileHandle("current", { create: true });
		await dir.getDirectoryHandle("c".repeat(32), { create: true });
		const stop = new AbortController();
		globalThis.closeReview = () => stop.abort();
		globalThis.reviewDone = navigator.locks.request(lockName(record.id), () =>
			checkOwnStart(bunix, record, release, stop.signal)
				.catch(e => { if (e !== stop.signal.reason) throw e; }));
	});
	const panel = tab.p.getByRole("dialog", { name: "Repair My Linux" });
	const save = panel.getByRole("button", { name: "Save my data disk" });
	const before = await diskSnapshot(tab, "b".repeat(32));
	let downloads = 0;
	tab.p.on("download", () => downloads++);
	await save.click();
	await tab.p.waitForFunction(() => !document.querySelector("dialog[open] button.main").disabled);
	const status = await panel.getByRole("status").innerText();
	x.note(status);
	await picture(tab, "own-unfinished-export");
	x.match(status, /no complete data disk to save/i, "explain why export stopped");
	x.eq(await save.count(), 0, "no second export is offered");
	x.eq(downloads, 0, "no download started");
	x.eq(await diskSnapshot(tab, "b".repeat(32)), before, "the source and temporary directories match");
	x.ok(await panel.getByRole("button", { name: "Choose a whole copy" }).isEnabled(), "repair is available");
	await tab.p.evaluate(async () => { closeReview(); await reviewDone; });
}

await main({
	"unfinished-export": { options: dialogSite, run: unfinishedExport },
	"incomplete-dialog": { options: dialogSite, run: incompleteDialog },
	"unfinished-page": { run: x => unfinishedDisk(x, true) },
	"unfinished-disk": { options: dialogSite, run: unfinishedDisk },
	"save-data-page": { run: x => repairFromBackup(x, "missing", { saveData: true }) },
	"save-data": { options: dialogSite, run: x => repairFromBackup(x, "missing", { openDialog: true, saveData: true }) },
	"repair-dialog": { options: dialogSite, run: x => repairFromBackup(x, "damaged", { openDialog: true }) },
	"missing-dialog": { options: dialogSite, run: x => repairFromBackup(x, "missing", { openDialog: true }) },
	repair: { run: x => repairFromBackup(x) },
	"repair-page": { run: x => repairFromBackup(x, "damaged", { saveData: true }) },
	"missing-page": { run: x => repairFromBackup(x, "missing") },
	missing: { run: x => cold(x, "missing") },
	damaged: { run: x => cold(x, "damaged") },
	fallback: { run: x => cold(x, "missing", true) },
});
