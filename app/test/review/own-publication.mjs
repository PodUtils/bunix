// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { Machines, opens } from "../../src/machines.ts";
import { imageName, ownRelease } from "../../src/setup/own.ts";
import { PLAIN } from "../../src/setup/recipe.ts";
import { newSetup } from "../../src/setup/state.ts";
import { release } from "../unit/fakes.ts";

// Keep the bytes visible after each close. A new reader sees only those bytes.
function directory(files, dirs, closed, path = "") {
	const missing = () => new DOMException("Missing entry", "NotFoundError");
	return {
		async getDirectoryHandle(name, { create = false } = {}) {
			const key = path + name + "/";
			if (create) dirs.add(key);
			if (!dirs.has(key)) throw missing();
			return directory(files, dirs, closed, key);
		},
		async *keys() {
			const names = new Set();
			for (const key of [...dirs, ...files.keys()]) {
				if (key !== path && key.startsWith(path)) names.add(key.slice(path.length).split("/")[0]);
			}
			yield* names;
		},
		async getFileHandle(name, { create = false } = {}) {
			const key = path + name;
			if (!files.has(key)) {
				if (!create) throw missing();
				files.set(key, "");
			}
			return {
				async getFile() { return new Blob([files.get(key)]); },
				async createWritable() {
					let next = "";
					return {
						async write(text) { next = text; },
						async close() {
							files.set(key, next);
							closed(key);
						},
					};
				},
			};
		},
	};
}

test("a visible imported machine can recover its plan after each committed write", async () => {
	const { release: published } = await release();
	const volume = { digest: "1".repeat(64), bytes: 5000, chunks: "AAAA", tree: "2".repeat(64) };
	const info = { id: "alpine", title: "Alpine Linux", version: "3" };
	const plan = ownRelease([volume], info, "test", published);
	const setup = newSetup({ format: 1, system: "test", features: [], settings: PLAIN }, true);
	const files = new Map(), dirs = new Set(), cuts = [];
	const id = "a".repeat(32);
	const root = directory(files, dirs, (key) => {
		cuts.push({ key, files: new Map(files), dirs: new Set(dirs) });
	});
	const writer = new Machines(async () => root);
	await writer.create({ id, release: plan, system: "test", own: info.id, setup });

	let visible = 0;
	const faults = [];
	for (const cut of cuts) {
		const reader = new Machines(async () => directory(cut.files, cut.dirs, () => {}));
		const record = await reader.get(id);
		if (!record || !opens(record)) continue;
		visible++;
		try {
			const result = await reader.startWith(id, async () => published);
			assert.equal(result.release.systems.test.image, volume.digest);
		} catch (e) {
			faults.push(`after closing ${cut.key}: ${e.message}`);
		}
	}
	assert.ok(visible, "the completed import must be visible");
	assert.deepEqual(faults, [], "every visible record must start with its imported base");
});

test("a registry with a port can have a single host name", () => {
	for (const host of ["localhost:5000", "registry.example:5000", "registry:5000"]) {
		const ref = `${host}/team/linux:stable`;
		assert.equal(imageName(ref), ref);
	}
});
