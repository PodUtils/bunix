// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import test from "node:test";

test("the packer rejects an invalid piece size before reading an image", () => {
	const packer = join(import.meta.dirname, "../../app/pack.ts");
	for (const key of ["PIECE_KIB", "IMAGE_PIECE_KIB"]) {
		for (const size of ["0", "-256", "12", "unknown"]) {
			const result = spawnSync(process.execPath, [packer], {
				env: { WORK: ".", OUT: ".", [key]: size }, encoding: "utf8", timeout: 4000,
			});
			assert.ifError(result.error);
			assert.equal(result.status, 1);
			assert.match(result.stderr, new RegExp(key + " must be a positive multiple of 256 KiB"));
		}
	}
});

test("the first-visit gate checks both builds, each pair and the full download", async () => {
	// @ts-expect-error: the benchmark module has no type declarations.
	const { checkPairs } = await import("../site/test/check-pairs.mjs");
	const builds = ["old", "new"];
	function run(goal: string, candidateMs: number, candidateBytes: number, features: string[]) {
		const choice = goal === "firefox" ? "recommended" : "text";
		const head = { builds, choice, mode: "pairs", pairs: 10, mbit: 20, rttMs: 40 };
		const median = [100000000, candidateBytes].map((bytesSinceAddress, i) => ({
			ms: i ? candidateMs : 100000, bytesSinceAddress, bytesSinceClick: bytesSinceAddress - 1000000,
		}));
		const rows = Array.from({ length: 10 }, (_, i) => (i % 2 ? [1, 0] : [0, 1]).map(arm => ({
			pair: i + 1, site: arm ? "B" : "A", build: builds[arm], hardware: { logicalProcessors: 4 },
			browser: "sample", recipe: features, marks: { answer: median[arm] },
		}))).flat();
		return [head, ...rows, { builds, pairs: 10, median }];
	}
	const firefox = (ms: number, bytes: number, features = ["desktop", "browser"]) => checkPairs("firefox", builds, run("firefox", ms, bytes, features));
	assert.doesNotThrow(() => firefox(109999, 249999999));
	assert.throws(() => firefox(110000, 249999999), /110 seconds/);
	assert.throws(() => firefox(109999, 250000000), /250 MB/);
	assert.throws(() => firefox(90000, 80000000, []), /missing desktop/);
	assert.doesNotThrow(() => checkPairs("text", builds, run("text", 110000, 110000000, [])));
	assert.throws(() => checkPairs("scene", builds, run("scene", 100000, 100000001, [])), /bytes exceed/);
	const reordered = run("text", 100000, 100000000, []);
	[reordered[3], reordered[4]] = [reordered[4]!, reordered[3]!];
	assert.throws(() => checkPairs("text", builds, reordered));
});

test("guest reads count a shared download piece once and clip the last chunk", async () => {
	// @ts-expect-error: the benchmark module has no type declarations.
	const { coverage } = await import("../site/test/disk-reads.mjs");
	const part = { bytes: 973, piece: 400 };
	assert.deepEqual(coverage(part, 100, new Set([0, 1, 9])), {
		chunks: 3, chunkBytes: 273, pieces: 2, pieceBytes: 573, wholeBytes: 973,
	});
	for (const i of [-1, 0.5, 10]) assert.throws(() => coverage(part, 100, new Set([i])), /outside/);
});

test("the read trace uses the layers of the installed selection", async () => {
	// @ts-expect-error: the benchmark module has no type declarations.
	const { verifyDisks } = await import("../site/test/disk-reads.mjs");
	const disks = ["base", "desktop", "browser", "list"];
	assert.doesNotThrow(() => verifyDisks(disks, { disks: { desktop: {}, base: {}, browser: {}, list: {} } }));
	assert.throws(() => verifyDisks(disks, { disks: { base: {}, desktop: {} } }), /every selected disk/);
});
