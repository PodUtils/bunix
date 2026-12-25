// SPDX-License-Identifier: 0BSD
import { buildSync } from "esbuild";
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

function publicationCase(mode) {
	return { options, async run(x) {
		const tab = await open(x);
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
				for (const n of [0, 1]) {
					const f = await dir.getFileHandle(String(n), { create: true });
					const w = await f.createWritable();
					await w.write(new Uint8Array(8192).fill(24 + n));
					await w.close();
				}
				return { ok: true, id: "alpine", title: "Alpine", version: "3", volumes: 2 };
			};

			const stop = new AbortController();
			const create = app.machines.create;
			const why = mode === "space" ? "no space for the imported record" : "stopped by the user";
			let creations = 0;
			app.machines.create = async function(o) {
				creations++;
				if (o.own && mode === "space") throw new DOMException(why, "QuotaExceededError");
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
			const left = (await entries("images")).filter(n => !before.includes(n));
			const helpers = (await entries("machines-2")).filter(n => !machineIds.includes(n));
			const imports = await entries("imports");
			await app.clean();
			const afterClean = (await entries("images")).filter(n => !before.includes(n));
			return { message, why, creations, left, helpers, imports, afterClean };
		}, { settings: PLAIN, mode });
		x.eq(got.creations, mode === "stop-first" ? 0 : 2, "creation attempts");
		x.eq(got.message, got.why, "the caller received the reason");
		x.eq(got.helpers, [], "helper records after failure");
		x.eq(got.imports, [], "staged volumes after failure");
		if (mode !== "space") return;
		x.eq(got.afterClean, [], "explicit collection can reclaim the unreferenced volumes");
		x.eq(got.left, [], "unreferenced stores after the failed import returned");
	} };
}

await main({
	space: publicationCase("space"),
	"stop-first": publicationCase("stop-first"),
	"stop-record": publicationCase("stop-record"),
});
