// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { Machines } from "../../src/machines.ts";
import { PLAIN } from "../../src/setup/recipe.ts";
import { newSetup } from "../../src/setup/state.ts";
import { asRoot, MemDir, release } from "../unit/fakes.ts";

const helper = "1".repeat(32), other = "2".repeat(32);

async function fixture() {
	const root = new MemDir(), machines = new Machines(asRoot(root));
	const plan = (await release()).release;
	const record = await machines.create({ id: other, system: "test", release: plan });
	await machines.made(record);
	const top = await root.getDirectoryHandle("machines-2");
	const neighbor = await top.getDirectoryHandle(other);
	const file = await neighbor.getFileHandle("review-marker", { create: true });
	const writer = await file.createWritable();
	await writer.write("existing work");
	await writer.close();
	return { root, machines, top, neighbor, plan };
}

async function recover(root) {
	const machines = new Machines(asRoot(root));
	await machines.sweep((_id, work) => work());
	return machines;
}

async function marker(neighbor) {
	const file = await neighbor.getFileHandle("review-marker");
	return (await file.getFile()).text();
}

test("recovery preserves an existing disk beside an unreadable record", async () => {
	const { root, neighbor } = await fixture();
	const record = await neighbor.getFileHandle("machine.json");
	await (await record.createWritable()).close();
	await recover(root);
	const top = await root.getDirectoryHandle("machines-2");
	assert.equal(await marker(await top.getDirectoryHandle(other)), "existing work");
});

test("recovery removes a new helper when its first record write runs out of space", async () => {
	const { root, machines, top, plan } = await fixture();
	const getDir = top.getDirectoryHandle.bind(top);
	let injected = 0;
	top.getDirectoryHandle = async (name, options) => {
		const dir = await getDir(name, options);
		if (name === helper && options?.create && !injected) {
			const getFile = dir.getFileHandle.bind(dir);
			dir.getFileHandle = async (name, options) => {
				const file = await getFile(name, options);
				if (name === "machine.json" && options?.create && !injected) {
					file.createWritable = async () => {
						injected++;
						throw new DOMException("no space for the first record", "QuotaExceededError");
					};
				}
				return file;
			};
		}
		return dir;
	};
	const setup = newSetup({ format: 1, system: "test", features: [], settings: PLAIN }, true);
	try {
		await assert.rejects(machines.create({
			id: helper, release: plan, system: "test", setup, helper: true,
		}), { name: "QuotaExceededError" });
	} finally {
		top.getDirectoryHandle = getDir;
	}
	assert.equal(injected, 1);
	const reader = await recover(root);
	assert.equal(await marker(await top.getDirectoryHandle(other)), "existing work");
	assert.deepEqual((await reader.list()).map(r => r.id), [other]);
	const remaining = [];
	for await (const name of top.keys()) remaining.push(name);
	assert.deepEqual(remaining.sort(), [other], "physical machine directories after recovery");
});
