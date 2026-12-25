// SPDX-License-Identifier: 0BSD
import { createHash } from "node:crypto";
import { Tab } from "../site.ts";
import { lockName } from "../../src/machines.ts";
import { main } from "../case.ts";
import { open } from "../setup-steps.ts";
import { ownRelease } from "../../src/setup/own.ts";
import { PLAIN } from "../../src/setup/recipe.ts";
import { newSetup } from "../../src/setup/state.ts";

async function cutPublication(x, at) {
	const tab = await open(x);
	const release = x.s.release, system = release.system;
	const printed = createHash("sha256").update("review volume").digest();
	const volume = {
		digest: printed.toString("hex"), bytes: 13, chunks: printed.toString("base64"),
		tree: createHash("sha256").update(printed).digest("hex"),
	};
	const info = { id: "alpine", title: "Alpine Linux", version: "3" };
	const setup = newSetup({ format: 1, system, features: [], settings: PLAIN }, true);
	const id = "a".repeat(32), other = "b".repeat(32);
	const plan = ownRelease([volume], info, system, release);

	await tab.p.evaluate(async ({ id, other, system, setup, plan, at, lock }) => {
		const root = await (await navigator.storageBuckets.open("web-disk")).getDirectory();
		const machines = bunix.machines;
		await machines.create({ id: other, system, release: bunix.newest, setup });
		const top = await root.getDirectoryHandle("machines-2");
		const neighbor = await top.getDirectoryHandle(other);
		const file = await neighbor.getFileHandle("review-marker", { create: true });
		const w = await file.createWritable();
		await w.write("existing work");
		await w.close();

		const proto = FileSystemDirectoryHandle.prototype, original = proto.getFileHandle;
		proto.getFileHandle = async function(name, options) {
			const pause = () => { globalThis.atCut = true; return new Promise(() => {}); };
			if (this.name === id && options?.create && at === "release" && name.startsWith("release-")) await pause();
			const file = await original.call(this, name, options);
			if (this.name === id && options?.create && name === "machine.json") {
				if (at === "record") await pause();
				if (at === "published") {
					const open = file.createWritable.bind(file);
					file.createWritable = async (...args) => {
						const out = await open(...args), close = out.close.bind(out);
						out.close = async () => { await close(); await pause(); };
						return out;
					};
				}
			}
			return file;
		};
		void navigator.locks.request(lock, () => machines.create({ id, system, release: plan, setup, own: "alpine" }))
			.catch((e) => { globalThis.reviewError = String(e); });
	}, { id, other, system, setup, plan, at, lock: lockName(id) });
	await tab.waitFor("globalThis.atCut || globalThis.reviewError");
	x.eq(await tab.p.evaluate("globalThis.reviewError ?? null"), null, "the requested write was reached");
	x.b.kill("browser");
	await x.b.gone();
	await x.browser();

	// Inspect the same origin without starting either record as a guest.
	const inspect = await x.b.ctx.newPage();
	await inspect.goto(new URL("config.json", x.s.url).href);
	const result = await inspect.evaluate(async ({ id, other }) => {
		const root = await (await navigator.storageBuckets.open("web-disk")).getDirectory();
		const top = await root.getDirectoryHandle("machines-2");
		const neighbor = await top.getDirectoryHandle(other);
		const read = async (dir, name) => (await (await dir.getFileHandle(name)).getFile()).text();
		const marker = await read(neighbor, "review-marker");
		let record;
		try {
			const dir = await top.getDirectoryHandle(id);
			const text = await read(dir, "machine.json");
			if (!text) return { marker, publishedWithoutPlan: false };
			record = JSON.parse(text);
			await read(dir, `release-${record.release}.json`);
		} catch (e) {
			if (e.name !== "NotFoundError") throw e;
			return { marker, publishedWithoutPlan: !!record?.setup };
		}
		return { marker, publishedWithoutPlan: false };
	}, { id, other });
	x.eq(result.marker, "existing work", "the other machine after the kill");
	x.eq(result.publishedWithoutPlan, false, "visible setup whose local release is missing after a browser kill");
	const back = await Tab.open(x.b, { url: x.s.url + "?new" });
	await back.waitView("setup");
	const recovered = await back.p.evaluate(async ({ id, other }) => {
		const root = await (await navigator.storageBuckets.open("web-disk")).getDirectory();
		const top = await root.getDirectoryHandle("machines-2");
		const neighbor = await top.getDirectoryHandle(other);
		const marker = await (await (await neighbor.getFileHandle("review-marker")).getFile()).text();
		const ids = (await Array.fromAsync(top.keys())).sort();
		const record = await bunix.machines.get(id);
		const plan = record && await bunix.machines.release(id);
		return { marker, ids, image: plan?.systems[record.system].image ?? null };
	}, { id, other });
	const finished = at === "published";
	x.eq(recovered, { marker: "existing work", ids: finished ? [id, other] : [other], image: finished ? volume.digest : null },
		"one return kept the complete machines and cleared unfinished work");
}

await main({
	publication: { run: x => cutPublication(x, "release") },
	"empty-record": { run: x => cutPublication(x, "record") },
	"closed-record": { run: x => cutPublication(x, "published") },
});
