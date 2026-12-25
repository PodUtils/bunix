// SPDX-License-Identifier: 0BSD
import { createHash } from "node:crypto";
import { main } from "../case.ts";
import { open } from "../setup-steps.ts";
import { ownRelease } from "../../src/setup/own.ts";
import { PLAIN } from "../../src/setup/recipe.ts";
import { newSetup } from "../../src/setup/state.ts";

await main({
	publication: { async run(x) {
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

		await tab.p.evaluate(async ({ id, other, system, setup, plan }) => {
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
				if (this.name === id && name.startsWith("release-") && options?.create) {
					globalThis.atRelease = true;
					await new Promise(() => {});
				}
				return original.call(this, name, options);
			};
			void machines.create({ id, system, release: plan, setup, own: "alpine" })
				.catch((e) => { globalThis.reviewError = String(e); });
		}, { id, other, system, setup, plan });
		await tab.waitFor("globalThis.atRelease || globalThis.reviewError");
		x.eq(await tab.p.evaluate("globalThis.reviewError ?? null"), null, "the release write was reached");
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
				record = JSON.parse(await read(dir, "machine.json"));
				await read(dir, `release-${record.release}.json`);
			} catch (e) {
				if (e.name !== "NotFoundError") throw e;
				return { marker, publishedWithoutPlan: !!record?.setup };
			}
			return { marker, publishedWithoutPlan: false };
		}, { id, other });
		x.eq(result.marker, "existing work", "the other machine after the kill");
		x.eq(result.publishedWithoutPlan, false, "visible setup whose local release is missing after a browser kill");
	} },
});
