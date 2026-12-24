// SPDX-License-Identifier: 0BSD
// A Node boot must read only the pack files selected for that machine.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { nodeHost } from "./host/node.mjs";

const dir = await mkdtemp(path.join(tmpdir(), "aot-node-packs-"));
const file = (name) => path.join(dir, name);
const wasm = Buffer.from("0061736d01000000", "hex");
let host;
try {
	await mkdir(file("js"));
	await writeFile(file("js/node.ts"), `
export const bundledBoot = () => ({});
export function createKernel(options) {
	const state = Promise.withResolvers();
	const packs = [...options.packs.packs];
	return {
		stats: () => packs.length, addPacks: (more) => packs.push(...more),
		exited: state.promise, stop: () => state.resolve({kind: "exit"}),
	};
}`);
	await writeFile(file("kernel"), wasm);
	await writeFile(file("bad"), "invalid");
	host = await nodeHost({src: dir, bundle: file("kernel"), workdir: dir,
		packs: [file("missing"), file("valid"), file("bad")]});
	const off = await host.start({packs: []});
	assert.equal(await off.stats(), 0);
	await off.kill();
	await writeFile(file("valid"), wasm);
	const on = await host.start({packs: [1]});
	assert.equal(await on.stats(), 1);
	await on.kill();
	await assert.rejects(host.start({packs: [2]}), WebAssembly.CompileError);

	const late = await host.start({packs: [0], late: 100});
	assert.equal(await late.stats(), 0);
	writeFileSync(file("missing"), wasm);
	for (let i = 0; i < 100 && !await late.stats(); i++) {
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	assert.equal(await late.stats(), 1);
	await late.kill();
	console.log("Node pack selection and late load passed");
} finally {
	await host?.close();
	await rm(dir, {recursive: true, force: true});
}
