// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { Content } from "../../src/content.ts";
import { Machines } from "../../src/machines.ts";
import { dropOldContent, oldMachines, versionFor } from "../../src/versions.ts";
import { asRoot, MemCaches, MemDir, release } from "./fakes.ts";

const A = "a".repeat(32), B = "b".repeat(32), C = "c".repeat(32), R1 = "1".repeat(64), R2 = "2".repeat(64);
/** A machine as the first public version wrote it. */
async function old(root: MemDir, id: string, record: unknown): Promise<void> {
	const d = await (await root.getDirectoryHandle("machines", { create: true })).getDirectoryHandle(id, { create: true });
	d.files.set("machine.json", new TextEncoder().encode(typeof record === "string" ? record : JSON.stringify(record)));
}
const dir = (d: MemDir) => d as unknown as FileSystemDirectoryHandle;

test("the machines of an older version are found, and never touched", async () => {
	const root = new MemDir();
	assert.deepEqual(await oldMachines(dir(root)), []);
	await old(root, A, { format: 1, state: "ready", used: 5, release: R1 });
	await old(root, B, { format: 1, state: "ready", used: 9, release: "../x" });
	await old(root, C, { format: 1, state: "making", used: 99, release: R1 });
	await old(root, "d".repeat(32), "");
	await old(root, "no id", { state: "ready" });
	assert.deepEqual(await oldMachines(dir(root)), [{ id: B, used: 9, protocol: 1, release: null }, { id: A, used: 5, protocol: 1, release: R1 }]);
	// The new page does not see them as its own, and its clean-up of cut work does not reach them.
	const m = new Machines(asRoot(root));
	assert.deepEqual(await m.list(), []);
	await m.sweep(async (_, work) => work());
	assert.equal(root.dirs.get("machines")!.dirs.size, 5);
});

test("what an older version kept goes only with its last machine", async () => {
	const root = new MemDir(), dropped: string[] = [], store = { delete: async (n: string) => !!dropped.push(n) };
	await old(root, C, { state: "making" });
	await (await root.getDirectoryHandle("c", { create: true })).getDirectoryHandle(R1, { create: true });
	await (await root.getDirectoryHandle("images", { create: true })).getDirectoryHandle(R2, { create: true });
	await dropOldContent(dir(root), store);
	assert.ok(root.dirs.has("c"));
	assert.deepEqual(dropped, []);
	root.dirs.get("machines")!.dirs.clear();
	await dropOldContent(dir(root), store);
	assert.ok(!root.dirs.has("c"));
	assert.ok(root.dirs.get("images")!.dirs.has(R2));
	assert.deepEqual(dropped, ["bunix-content"]);
	await dropOldContent(dir(root), store);
});

test("the version of the same release is taken, then one with the same protocol, and nothing else", async () => {
	const v = (protocol: unknown, build: unknown, r: string) => ({ protocol, build, release: r, run: 7 });
	const content = (list: unknown, there = /^\/v\/[0-9a-f]{12}\/$/) => new Content({ page: new URL("http://site/"), caches: new MemCaches(), root: asRoot(new MemDir()), fetch: async (u) => {
		const { pathname } = new URL(String(u));
		if (pathname === "/releases.json") return new Response(JSON.stringify(list));
		return new Response(null, { status: there.test(pathname) ? 200 : 404 });
	} });
	const versions = [v(2, "222222222222", R2), v(1, "111111111111", R2), v(1, "111111111110", R1)], m = { protocol: 1, release: R1 };
	assert.equal(await versionFor(m, content({ versions })), "v/111111111110/");
	assert.equal(await versionFor({ ...m, release: "3".repeat(64) }, content({ versions })), "v/111111111111/");
	assert.equal(await versionFor({ ...m, release: null }, content({ versions })), "v/111111111111/");
	assert.equal(await versionFor({ ...m, protocol: 7 }, content({ versions })), null);
	assert.equal(await versionFor(m, content({ versions }, /none/)), null, "the host does not have the page");
	for (const list of [null, {}, { versions: "x" }, { versions: [null, 7, v(1, "../../x", R1), v(1, "https://evil/", R1), v("1", "111111111111", R1)] }]) assert.equal(await versionFor(m, content(list)), null, JSON.stringify(list));
});

test("a clean-up of the images stays in the directory of this version", async () => {
	const root = new MemDir(), c = new Content({ page: new URL("http://site/"), caches: new MemCaches(), root: asRoot(root), fetch: async () => new Response(null, { status: 404 }) }), r = await release();
	for (const top of ["c", "images"]) await (await root.getDirectoryHandle(top, { create: true })).getDirectoryHandle(R1, { create: true });
	assert.deepEqual(await c.collect(async () => new Set([r.name])), [R1]);
	assert.ok(root.dirs.get("c")!.dirs.has(R1));
});
