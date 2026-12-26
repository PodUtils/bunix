// SPDX-License-Identifier: 0BSD
import { openAsBlob, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { buildSync } from "esbuild";
import { readEnvelope } from "../../src/envelope.ts";
import { PLAIN } from "../../src/setup/recipe.ts";
import { main } from "../case.ts";
import { Tab, TestSite } from "../site.ts";
import { active } from "./own-active.mjs";
import { removeFromHome } from "./own-remove.mjs";
import { title } from "./own-title.mjs";
import { many } from "./own-many.mjs";
import { bootSpace } from "./own-boot-space.mjs";

// own-maker.py alpine DIR writes the checked volumes from the native maker.
const dir = process.env.REVIEW_VOLUMES;
const picker = "delete globalThis.showSaveFilePicker; delete globalThis.showDirectoryPicker";
const module = buildSync({
	entryPoints: ["app/src/setup/own.ts"], bundle: true, format: "esm",
	platform: "browser", write: false,
}).outputFiles[0].contents;

async function publish(tab, cut = "") {
	const info = JSON.parse(readFileSync(join(dir, "result.json"), "utf8"));
	await tab.p.evaluate(() => {
		document.getElementById("review-volumes")?.remove();
		const input = document.createElement("input");
		input.id = "review-volumes";
		input.type = "file";
		input.multiple = true;
		document.body.append(input);
	});
	await tab.p.setInputFiles("#review-volumes", info.layers.map((_, n) => join(dir, String(n))));
	const id = await tab.p.evaluate(async ({ info, settings, cut }) => {
		const { makeOwn } = await import("/review-own.js");
		const release = structuredClone(bunix.newest);
		release.systems[release.system].agent.limits.import = 600;
		const files = [...document.getElementById("review-volumes").files];
		const pause = async at => {
			if (cut !== at) return;
			globalThis.reviewAt = at;
			await new Promise(() => {});
		};
		if (cut.startsWith("store")) {
			const channel = new BroadcastChannel("review-import");
			channel.onmessage = e => { globalThis.reviewAt = e.data; };
			const Original = Worker;
			globalThis.Worker = class extends Original {
				constructor(url, opts) {
					super(opts?.name === "files" ? `/review-files.js?cut=${cut}` : url, opts);
				}
			};
		}
		if (cut === "commit") {
			const create = bunix.machines.create;
			bunix.machines.create = async function(o) {
				if (o.own) await pause("commit");
				return create.call(this, o);
			};
		}
		const machine = new EventTarget();
		machine.exec = async () => ({ exitCode: 0 });
		machine.ask = async (_, { place }) => {
			if (cut === "quotaStage") await globalThis.reviewLimit();
			const root = await (await navigator.storageBuckets.open("web-disk")).getDirectory();
			const top = await root.getDirectoryHandle("imports", { create: true });
			const dest = await top.getDirectoryHandle(place, { create: true });
			for (const [n, file] of files.entries()) {
				const handle = await dest.getFileHandle(String(n), { create: true });
				const out = await handle.createWritable();
				if (cut === "partial" && n === 1) {
					await out.write(file.slice(0, 4096));
					await pause("partial");
				}
				await file.stream().pipeTo(out);
				await pause(`staged${n + 1}`);
			}
			if (cut === "hold-staged") await new Promise(resolve => { globalThis.reviewContinue = resolve; });
			if (cut === "quotaStore") await globalThis.reviewLimit();
			return { ...info, volumes: info.layers };
		};
		const record = await makeOwn({
			app: bunix, release, source: new File([], "alpine.tar.gz"), settings,
			stop: new AbortController().signal,
			view: { step() {}, line() {}, bytes() {}, far() {} },
			work: () => ({
				load: () => pause("helper"), start: async () => {}, end: async () => {},
				session: { machine },
			}),
		});
		return record.id;
	}, { info, settings: PLAIN, cut });
	return { info, id };
}

async function start(x, tab) {
	const { info, id } = await publish(tab);
	await tab.p.evaluate(async id => {
		const record = await bunix.machines.get(id);
		void bunix.open(record).catch(e => { globalThis.reviewError = String(e); });
	}, id);
	await tab.waitFor("globalThis.reviewError || document.body.dataset.view === 'problem' || document.getElementById('setup').dataset.page === 'ready'", 240_000);
	x.eq(await tab.p.evaluate("globalThis.reviewError ?? null"), null, "opening the imported machine");
	x.eq(await tab.p.evaluate("document.getElementById('setup').dataset.page"), "ready", "setup of the native volumes");
	await tab.p.click("#setup button.main");
	await tab.waitRunning();
	return info;
}

const details = tab => tab.p.evaluate(() => {
	const { system, record } = bunix.session;
	return {
		volumes: [system.image, ...system.layers ?? []],
		own: record.own ?? null, family: system.family, title: system.title, version: system.version,
		ops: Object.keys(system.agent.limits).sort(),
	};
});

const build = JSON.parse(readFileSync(join(process.env.OUT, "site.json"), "utf8")).build;
const workerCut = `
import "/p/${build}/files-worker.js";
const cut = new URL(location.href).searchParams.get("cut");
const get = FileSystemDirectoryHandle.prototype.getDirectoryHandle;
let stores = 0;
FileSystemDirectoryHandle.prototype.getDirectoryHandle = async function(name, opts) {
	if (this.name === "images" && opts?.create && "store" + ++stores === cut) {
		new BroadcastChannel("review-import").postMessage(cut);
		await new Promise(() => {});
	}
	return get.call(this, name, opts);
};`;

const options = { first(_req, res, path) {
	if (path !== "/review-own.js" && path !== "/review-files.js") return false;
	res.writeHead(200, {
		"Content-Type": "text/javascript",
		"Cross-Origin-Embedder-Policy": "require-corp",
		"Cross-Origin-Resource-Policy": "same-origin",
	}).end(path === "/review-own.js" ? module : workerCut);
	return true;
} };

async function cutStart(x, when) {
	const a = await x.tab();
	await a.waitView("setup");
	const { info, id } = await publish(a);
	await a.p.evaluate(async ({ id, when }) => {
		const begin = bunix.begin;
		bunix.begin = function(...args) {
			const session = begin.apply(this, args), start = session.start.bind(session);
			session.start = async (...params) => {
				if (when === "running") {
					await start(...params);
					await session.machine.ready;
					const r = await session.machine.exec({
						file: "/bin/sh", user: "user",
						args: ["-c", "echo durable >/home/user/review-start && sync"],
					});
					if (r.exitCode !== 0) throw new Error(r.stderr);
				}
				globalThis.reviewCut = true;
				await new Promise(() => {});
			};
			return session;
		};
		void bunix.open(await bunix.machines.get(id)).catch(e => { globalThis.reviewError = String(e); });
	}, { id, when });
	await a.waitFor("globalThis.reviewCut || globalThis.reviewError", 120_000);
	x.eq(await a.p.evaluate("globalThis.reviewError ?? null"), null, "reached the first start");
	x.b.kill("browser");
	await x.b.gone();
	await x.browser();
	const b = await Tab.open(x.b, { url: `${x.s.url}?m=${id}` });
	await b.waitFor("document.body.dataset.view === 'problem' || document.getElementById('setup').dataset.page === 'ready'", 240_000);
	x.eq(await b.p.evaluate("document.getElementById('setup').dataset.page"), "ready", "setup recovered after the kill");
	await b.p.click("#setup button.main");
	await b.waitRunning();
	x.eq((await details(b)).volumes, info.layers.map(v => v.sha256), "recovered on the original volumes");
	x.eq(await b.p.evaluate("bunix.record.id"), id, "the same machine recovered");
	if (when === "running") x.eq(await b.must("cat /home/user/review-start", "user"), "durable", "flushed guest work after a kill");
	x.note(`Recovered ${id} with ${info.layers.length} volumes after the ${when} boundary.`);
}

async function neighbor(tab) {
	return tab.p.evaluate(async () => {
		const release = bunix.newest;
		const id = crypto.randomUUID().replaceAll("-", "");
		const r = await navigator.locks.request(`bunix-machine-${id}`, async () => {
			const record = await bunix.machines.create({ id, release, system: release.system });
			return bunix.machines.made(record);
		});
		const root = await (await navigator.storageBuckets.open("web-disk")).getDirectory();
		const dir = await (await root.getDirectoryHandle("machines-2")).getDirectoryHandle(r.id);
		const out = await (await dir.getFileHandle("review-marker", { create: true })).createWritable();
		await out.write("existing work");
		await out.close();
		return r.id;
	});
}

async function cutImport(x, cut) {
	const a = await x.tab();
	await a.waitView("setup");
	const other = await neighbor(a);
	if (cut === "choice") {
		await a.p.evaluate(async () => {
			const release = structuredClone(bunix.newest);
			release.systems[release.system].agent.limits.import = 600;
			await bunix.setup.open(release, [], null, true);
		});
		await a.p.click("#setup-bring");
		await a.p.waitForSelector("#own-choose");
	} else {
		const pending = publish(a, cut);
		void pending.catch(() => {});
		await Promise.race([pending.then(() => { throw new Error(`missed boundary ${cut}`); }), a.waitFor(`globalThis.reviewAt === ${JSON.stringify(cut)}`)]);
	}
	x.b.kill("browser");
	await x.b.gone();
	await x.browser();
	const b = await Tab.open(x.b, { url: `${x.s.url}?new` });
	await b.waitView("setup");
	const actual = await inventory(b, other);
	x.eq(actual, { marker: "existing work", machines: [other], staged: [], images: [] }, `physical files on the next visit after ${cut}`);
	const retry = await publish(b);
	x.eq(await b.p.evaluate(async id => (await bunix.machines.get(id))?.own, retry.id), retry.info.id, "retry committed");
}

async function inventory(tab, other) {
	return tab.p.evaluate(async other => {
		const root = await (await navigator.storageBuckets.open("web-disk")).getDirectory();
		const names = async path => {
			try {
				const dir = await root.getDirectoryHandle(path), out = [];
				for await (const name of dir.keys()) out.push(name);
				return out.sort();
			} catch (e) {
				if (e.name === "NotFoundError") return [];
				throw e;
			}
		};
		const machine = await (await root.getDirectoryHandle("machines-2")).getDirectoryHandle(other);
		const marker = await (await (await machine.getFileHandle("review-marker")).getFile()).text();
		// Opening setup can check the site's current image and create its cache.
		const needed = await bunix.machines.needs();
		for (const [digest, part] of Object.entries(bunix.newest.parts)) {
			needed.add(digest);
			if (part.tree) needed.add(part.tree);
		}
		const images = (await names("images")).filter(name => !needed.has(name));
		return { marker, machines: await names("machines-2"), staged: await names("imports"), images };
	}, other);
}

async function quota(x, stage) {
	const tab = await x.tab();
	await tab.waitView("setup");
	const other = await neighbor(tab);
	const cdp = await x.b.ctx.newCDPSession(tab.p), origin = new URL(x.s.url).origin;
	let capped = false;
	await tab.p.exposeFunction("reviewLimit", async () => {
		const { usage } = await cdp.send("Storage.getUsageAndQuota", { origin });
		await cdp.send("Storage.overrideQuotaForOrigin", { origin, quotaSize: usage + 256 * 1024 });
		capped = true;
	});
	let fault;
	try {
		await publish(tab, stage);
	} catch (e) {
		fault = String(e);
	} finally {
		await cdp.send("Storage.overrideQuotaForOrigin", { origin });
		await cdp.detach();
	}
	x.ok(capped, `the browser quota was set during ${stage}`);
	x.match(fault, /quota|disk-full/i, "the browser refused a write");
	const after = await inventory(tab, other);
	x.eq(after.marker, "existing work", "the other machine kept its file");
	x.eq(after.machines, [other], "the helper and partial machine are gone");
	x.eq(after.staged, [], "the staged files are gone");
	await tab.p.evaluate("bunix.clean()");
	x.eq((await inventory(tab, other)).images, [], "collection reclaimed unreferenced stores");
	const retry = await publish(tab);
	x.eq(await tab.p.evaluate(async id => (await bunix.machines.get(id))?.own, retry.id), retry.info.id, "retry after space became available");
	x.note(`${stage}: ${fault.split("\\n")[0]}. Retry succeeded.`);
	x.eq(after.images, [], "unreferenced image stores immediately after the quota failure");
}

const cuts = ["choice", "helper", "partial", "staged1", "staged2", "staged3", "store1", "store2", "store3", "commit"];
await main({
	...Object.fromEntries(cuts.map(cut => [cut, { options, run: x => cutImport(x, cut) }])),
	active: { options, run: x => active(x, publish, details) },
	title: { options, run: x => title(x, publish) },
	many: { options, run: x => many(x, start, details) },
	"quota-boot": { options, run: x => bootSpace(x, start, publish, details) },
	"quota-retry": { options, run: x => bootSpace(x, start, publish, details, true) },
	"quota-stage": { options, run: x => quota(x, "quotaStage") },
	"quota-store": { options, run: x => quota(x, "quotaStore") },
	visit: { options, async run(x) {
		const a = await x.tab();
		await a.waitView("setup");
		const info = await start(x, a);
		x.eq(await a.must("id -u", "user"), "1000", "ordinary account");
		const sum = await a.must("head -c 4096 /dev/urandom >/home/user/review-visit && sync && sha256sum /home/user/review-visit", "user");
		const id = await a.p.evaluate("bunix.record.id");
		await a.p.evaluate("bunix.session.sleep()");
		await x.b.close();
		await x.browser();
		const at = performance.now();
		const b = await Tab.open(x.b, { url: `${x.s.url}?m=${id}` });
		const report = await b.waitRunning(), elapsed = performance.now() - at;
		x.eq(report.how, "resumed", "a later visit resumes the imported guest");
		x.eq(await b.must("sha256sum /home/user/review-visit", "user"), sum, "the user's file at the next visit");
		x.eq((await details(b)).volumes, info.layers.map(v => v.sha256), "all imported volumes at the next visit");
		x.note(`${info.title}, resume ${report.readyMs} ms, address to running ${Math.round(elapsed)} ms.`);
	} },
	cost: { options, async run(x) {
		const a = await x.tab();
		await a.waitView("setup");
		const bytes = statSync(process.env.REVIEW_ARCHIVE).size;
		await a.p.evaluate(async () => {
			const bucket = await navigator.storageBuckets.open("web-disk");
			const root = await bucket.getDirectory();
			const total = async dir => {
				let bytes = 0;
				for await (const child of dir.values()) {
					bytes += child.kind === "directory" ? await total(child) : (await child.getFile()).size;
				}
				return bytes;
			};
			const inspect = async name => {
				try {
					return await total(await root.getDirectoryHandle(name));
				} catch (e) {
					if (e.name === "NotFoundError") return 0;
					throw e;
				}
			};
			const sample = async () => ({
				staged: await inspect("imports"), images: await inspect("images"),
				usage: (await bucket.estimate()).usage,
			});
			globalThis.reviewBefore = await sample();
			const create = bunix.machines.create;
			bunix.machines.create = async function(o) {
				if (o.own) globalThis.reviewPeak = await sample();
				return create.call(this, o);
			};
		});
		const now = performance.now(), { info, id } = await publish(a);
		const published = performance.now();
		const [base, peak] = await a.p.evaluate("[globalThis.reviewBefore, globalThis.reviewPeak]");
		const volumes = info.layers.reduce((n, v) => n + v.bytes, 0);
		x.eq(peak.staged - base.staged, volumes, "staged bytes at publication");
		x.note(`Archive ${bytes} B. Staging ${volumes} B. Image stores grew by ${peak.images - base.images} B. Bucket usage grew by ${peak.usage - base.usage} B.`);
		x.note(`Native volume handoff through publication took ${((published - now) / 1000).toFixed(2)} s.`);
		await a.p.evaluate(async id => { void bunix.open(await bunix.machines.get(id)); }, id);
		await a.waitFor("document.getElementById('setup').dataset.page === 'ready'", 300_000);
		x.note(`Publication to setup ready took ${((performance.now() - published) / 1000).toFixed(2)} s.`);
		await a.p.click("#setup button.main");
		await a.waitRunning();
		x.match(await a.must("cat /etc/os-release", "user"), new RegExp(`^ID="?${info.id}"?$`, "m"));
	} },
	update: { options, async run(x) {
		let a = await x.tab();
		await a.waitView("setup");
		await start(x, a);
		const before = await details(a), id = await a.p.evaluate("bunix.record.id");
		const old = x.s.main.kernel;
		const marker = await a.must("head -c 4096 /dev/urandom >/home/user/review-update && sync && sha256sum /home/user/review-update", "user");
		const stop = async () => {
			await a.p.evaluate("bunix.session.powerOff()");
			await a.waitFor("['off', 'gone'].includes(bunix.session?.state)");
		};
		const visit = async () => {
			await a.p.goto(`${x.s.url}?m=${id}`);
			return a.waitRunning(180_000);
		};
		await stop();
		const port = x.s.port;
		await x.s.stop();
		x.s.dir = process.env.REVIEW_UPDATE;
		await x.s.start(port);
		const newest = x.s.main.kernel;
		x.ok(newest !== old, "the update site publishes a different kernel");
		await a.p.evaluate("navigator.serviceWorker.ready.then(r => r.update()).then(() => true)");
		await a.p.evaluate(async () => {
			const r = await navigator.serviceWorker.ready;
			if (r.waiting) return;
			const worker = r.installing;
			if (!worker) throw new Error("the update did not install");
			await new Promise((resolve, reject) => {
				const timer = setTimeout(() => reject(new Error("the update did not finish installing")), 30_000);
				const check = () => {
					if (!["installed", "redundant"].includes(worker.state)) return;
					clearTimeout(timer);
					if (worker.state === "installed") resolve();
					else reject(new Error("the update worker could not install"));
				};
				worker.addEventListener("statechange", check);
				check();
			});
		});
		await a.p.close();
		a = await Tab.open(x.b, { url: `${x.s.url}?m=${id}` });
		await a.waitRunning(180_000);
		await a.waitFor(`bunix.newest?.systems[bunix.record.system].kernel === ${JSON.stringify(newest)}`);
		x.eq(await a.p.evaluate("bunix.session.system.kernel"), old, "the running machine keeps its proven kernel until shutdown");
		await stop();
		const pending = await a.p.evaluate(async id => {
			const r = await bunix.machines.get(id), plan = await bunix.machines.release(id);
			return { previous: r.previous, kernel: plan.systems[r.system].kernel };
		}, id);
		x.eq(pending.kernel, newest, "the next start is set to try the published kernel");
		x.ok(pending.previous, "the working plan remains available for rollback");
		const seen = await visit();
		x.eq(seen.how, "booted", "cold boot on the update");
		x.eq(await a.p.evaluate("bunix.session.system.kernel"), newest, "the updated guest reached running");
		x.eq(await a.must("sha256sum /home/user/review-update", "user"), marker, "user data after the update");
		x.eq(await details(a), before, "distribution, operations and ordered volumes after the update");
		x.note(`Cold boot on ${newest.slice(0, 12)} took ${seen.readyMs} ms. The 4096-byte user file survived.`);
	} },
	before: { options, run: x => cutStart(x, "before") },
	running: { options, run: x => cutStart(x, "running") },
	same: { options, async run(x) {
		const a = await x.tab(), b = await x.tab();
		await Promise.all([a.waitView("setup"), b.waitView("setup")]);
		const results = await Promise.allSettled([publish(a), publish(b)]);
		const outcomes = results.map(r => r.status === "fulfilled" ? "ok" : String(r.reason));
		const kept = results.filter(r => r.status === "fulfilled").map(r => r.value);
		x.ok(kept.length, "at least one concurrent import committed");
		const names = async (tab, path) => tab.p.evaluate(async path => {
			const root = await (await navigator.storageBuckets.open("web-disk")).getDirectory();
			const dir = await root.getDirectoryHandle(path);
			const list = [];
			for await (const n of dir.keys()) list.push(n);
			return list.sort();
		}, path);
		x.eq(await names(a, "imports"), [], "staging after both imports returned");
		x.eq(await names(a, "machines-2"), kept.map(r => r.id).sort(), "only committed records remain");
		// Finish the durability checks even when one of the concurrent imports failed.
		const failed = results.findIndex(r => r.status === "rejected");
		if (failed >= 0) {
			kept.push(await publish([a, b][failed]));
			x.note("The refused import succeeded when retried after the other tab committed.");
		}
		const [first, second] = kept;
		x.ok(first.id !== second.id, "separate records");
		x.eq(await names(a, "machines-2"), [first.id, second.id].sort(), "two published records");
		await removeFromHome(a, second.id);
		await a.p.evaluate("bunix.clean()");
		x.eq(await names(b, "machines-2"), [first.id], "the original machine survives collection");
		await b.p.evaluate(async id => { void bunix.open(await bunix.machines.get(id)); }, first.id);
		await b.waitFor("document.getElementById('setup').dataset.page === 'ready'", 240_000);
		await b.p.click("#setup button.main");
		await b.waitRunning();
		x.eq((await details(b)).volumes, first.info.layers.map(v => v.sha256), "the survivor boots on all shared volumes");
		x.match(await b.must("cat /etc/os-release", "user"), /^ID="?alpine"?$/m);
		x.note("Collection preserved the original machine. Its guest read Alpine's os-release.");
		x.eq(outcomes, ["ok", "ok"], "simultaneous imports of identical volumes");
	} },
	backup: { options, async run(x) {
		const a = await x.tab(picker);
		await a.waitView("setup");
		const info = await start(x, a), before = await details(a);
		x.eq(before.volumes, info.layers.map(v => v.sha256), "all native volumes before saving");
		x.eq([before.own, before.family, before.title, before.version], [info.id, info.id, info.title, info.version], "source machine identity");
		const sum = await a.must("head -c 8192 /dev/urandom >/home/user/review-file && sync && sha256sum /home/user/review-file", "user");
		await a.waitFor("bunix.session.machine.stats?.offline");
		await a.p.click("#m-save");
		await a.p.click("#save-whole");
		const download = a.p.waitForEvent("download", { timeout: 120_000 });
		await a.p.click("#save-ok");
		const file = join(x.dir, "whole.bunix");
		await (await download).saveAs(file);
		const head = await readEnvelope(await openAsBlob(file));
		x.eq([head.about.image, ...(head.about.layers ?? [])], before.volumes, "volumes in the whole backup");
		await a.p.evaluate("bunix.session.powerOff()");
		await a.waitFor("['off', 'gone'].includes(bunix.session?.state)");

		const site = await new TestSite().start();
		try {
			x.ok(site.port !== x.s.port, "a different origin");
			const b = await Tab.open(x.b, site, picker);
			await b.waitView("setup");
			const choose = b.p.waitForEvent("filechooser");
			await b.p.evaluate("void bunix.menu.do('open')");
			await (await choose).setFiles(file);
			await b.p.getByRole("dialog").getByRole("button", { name: "Open saved copy", exact: true }).click();
			await b.waitRunning(240_000);
			const after = await details(b);
			x.eq(await b.must("sha256sum /home/user/review-file", "user"), sum, "user file on the destination");
			x.eq(after.volumes, before.volumes, "volume order on the destination");
			x.note(`Cold boot on a fresh origin read the 8192-byte user file and matched ${after.volumes.length} volume digests in order.`);
			x.eq(after, before, "distribution and available operations after opening the backup");
		} finally {
			await site.stop();
		}
	} },
});
