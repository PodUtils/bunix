// SPDX-License-Identifier: 0BSD
import { buildSync } from "esbuild";
import { lockName } from "../../src/machines.ts";
import { main } from "../case.ts";
import { open } from "../setup-steps.ts";
import { PLAIN } from "../../src/setup/recipe.ts";

// Exercise the import coordinator and real storage worker without booting a
// guest. The helper supplies two small volumes in the normal staging format.
const module = buildSync({
	entryPoints: ["app/src/setup/own.ts"], bundle: true, format: "esm",
	platform: "browser", write: false,
}).outputFiles[0].contents;
const options = { first(_req, res, path) {
	if (path !== "/review-own.js") return false;
	res.writeHead(200, { "Content-Type": "text/javascript" }).end(module);
	return true;
} };

// This tab commits a reference to the same base after the first import fails.
async function otherPublisher(x, first) {
	const other = await x.tab();
	await other.waitView("setup");
	const id = "b".repeat(32);
	await other.p.evaluate(async ({ id, lock }) => {
		const { ownRelease } = await import("/review-own.js");
		const held = Promise.withResolvers(), base = Promise.withResolvers();
		globalThis.publishBase = base.resolve;
		globalThis.published = bunix.content.hold(async () => {
			held.resolve();
			const volume = await base.promise, system = bunix.newest.system;
			const info = { id: "alpine", title: "Alpine", version: "3" };
			const release = ownRelease([volume], info, system, bunix.newest);
			return navigator.locks.request(lock, async () => {
				const record = await bunix.machines.create({ id, release, system, own: info.id });
				await bunix.machines.made(record);
				return id;
			});
		});
		await held.promise;
	}, { id, lock: lockName(id) });
	await first.p.exposeFunction("keepBase", volume => other.p.evaluate(volume => {
		globalThis.publishBase(volume);
		return globalThis.published;
	}, volume));
}

function publicationCase(mode) {
	return { options, async run(x) {
		const tab = await open(x);
		if (mode === "busy-space") await otherPublisher(x, tab);
		const got = await tab.p.evaluate(async ({ settings, mode }) => {
			const { makeOwn } = await import("/review-own.js");
			const app = bunix, release = structuredClone(app.newest);
			release.systems[release.system].agent.limits.import = 600;
			const root = await (await navigator.storageBuckets.open("web-disk")).getDirectory();
			const entries = async name => {
				try {
					const dir = await root.getDirectoryHandle(name), out = [];
					for await (const n of dir.keys()) out.push(n);
					return out.sort();
				} catch (e) {
					if (e.name === "NotFoundError") return [];
					throw e;
				}
			};
			const before = await entries("images"), machineIds = await entries("machines-2");
			const machine = new EventTarget();
			machine.exec = async () => ({ exitCode: 0 });
			machine.ask = async (_op, { place }) => {
				const top = await root.getDirectoryHandle("imports", { create: true });
				const dir = await top.getDirectoryHandle(place, { create: true });
				const layers = [];
				for (const n of [0, 1]) {
					const f = await dir.getFileHandle(String(n), { create: true });
					const w = await f.createWritable();
					const bytes = new Uint8Array(8192).fill(24 + n);
					layers.push({ bytes: bytes.length, sha256: new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).toHex() });
					if (mode === "changed-layer" && n === 1) bytes[0]++;
					await w.write(mode === "short-layer" && n === 1 ? bytes.subarray(1) : bytes);
					await w.close();
				}
				return { ok: true, id: "alpine", title: "Alpine", version: "3", volumes: layers };
			};

			const stop = new AbortController();
			const create = app.machines.create;
			const noSpace = mode === "space" || mode === "busy-space";
			const stagingFault = {
				"changed-layer": "content-damaged: the staged system volume differs from the maker output",
				"short-layer": "content-damaged: the staged system volume has the wrong size",
			}[mode];
			const why = stagingFault ?? (noSpace ? "no space for the imported record" : "stopped by the user");
			let creations = 0, base;
			app.machines.create = async function(o) {
				creations++;
				if (o.own && noSpace) {
					const digest = o.release.systems[o.system].image;
					base = { ...o.release.parts[digest], digest };
					throw new DOMException(why, "QuotaExceededError");
				}
				const record = await create.call(this, o);
				if (o.own && mode === "stop-record") stop.abort(new Error(why));
				return record;
			};
			if (mode === "stop-first") stop.abort(new Error(why));
			let message = "";
			try {
				await makeOwn({
					app, release, source: new File([], "root.tar"), settings,
					stop: stop.signal,
					view: { step() {}, line() {}, bytes() {}, far() {} },
					work: () => ({
						load: async () => {}, start: async () => {}, end: async () => {},
						session: { machine },
					}),
				});
			} catch (e) {
				message = e.message;
			} finally {
				app.machines.create = create;
			}
			const kept = mode === "busy-space" ? await globalThis.keepBase(base) : null;
			const expectedImages = kept ? [base.tree] : [];
			const leftover = async () => (await entries("images")).filter(n => !before.includes(n));
			let left = await leftover();
			if (mode === "busy-space") {
				const until = performance.now() + 20_000;
				while (left.length > expectedImages.length && performance.now() < until) {
					await new Promise(resolve => setTimeout(resolve, 200));
					left = await leftover();
				}
			}
			const helpers = (await entries("machines-2")).filter(n => !machineIds.includes(n));
			const imports = await entries("imports");
			await app.clean();
			const afterClean = (await entries("images")).filter(n => !before.includes(n));
			return { message, why, creations, left, helpers, imports, afterClean, kept, expectedImages };
		}, { settings: PLAIN, mode });
		x.eq(got.creations, ({ "stop-first": 0, "changed-layer": 1, "short-layer": 1 })[mode] ?? 2, "creation attempts");
		x.eq(got.message, got.why, "the caller received the reason");
		x.eq(got.helpers, got.kept ? [got.kept] : [], "helper records after failure");
		x.eq(got.imports, [], "staged volumes after failure");
		if (mode.startsWith("stop-")) return;
		x.eq(got.afterClean, got.expectedImages, "explicit collection can reclaim the unreferenced volumes");
		x.eq(got.left, got.expectedImages, "unreferenced stores after the failed import returned");
	} };
}

await main({
	space: publicationCase("space"),
	"changed-layer": publicationCase("changed-layer"),
	"short-layer": publicationCase("short-layer"),
	"busy-space": publicationCase("busy-space"),
	"stop-first": publicationCase("stop-first"),
	"stop-record": publicationCase("stop-record"),
});
