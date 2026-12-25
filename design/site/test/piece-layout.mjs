// SPDX-License-Identifier: 0BSD
// Check both packs before comparing the cost of the base image downloads.
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { checkPart, manifest, sha256 } from "../../../deploy/content.mjs";
import { pieceName } from "../../../app/src/release.ts";

function layout(dir) {
	const read = path => readFileSync(join(dir, path));
	const site = JSON.parse(read("site.json"));
	const release = manifest(join(dir, "c"), site.release);
	const digest = release.systems[release.system].image;
	const part = release.parts[digest];
	checkPart(join(dir, "c"), digest, part);
	const { piece, files, ...metadata } = part;
	assert.deepEqual(files, Array.from({ length: Math.ceil(part.bytes / piece) }, (_, i) => pieceName(i, piece)));
	for (const [i, file] of files.entries()) {
		const expected = Math.min(piece, part.bytes - i * piece);
		assert.equal(statSync(join(dir, "c", digest, file)).size, expected, file);
	}
	release.parts[digest] = metadata;

	// Include the scene. The shell list alone leaves out its pictures.
	const base = `p/${site.build}`;
	const assets = {};
	for (const file of readdirSync(join(dir, base), { recursive: true, withFileTypes: true })) {
		if (!file.isFile()) continue;
		const path = join(file.parentPath, file.name);
		assets[relative(join(dir, base), path)] = sha256(readFileSync(path));
	}
	const index = read("index.html").toString().replaceAll(base + "/", "p/BUILD/");
	return { piece, count: files.length, release, assets, index };
}

const [control, candidate] = process.argv.slice(2);
if (!candidate) throw Error("Pass the control and candidate site directories.");
const a = layout(control), b = layout(candidate);
assert.ok(b.piece < a.piece, "the candidate must have smaller base pieces");
assert.deepEqual(b.release, a.release, "the guest inputs and other parts must match");
assert.deepEqual(b.assets, a.assets, "the page code and pictures must match");
assert.equal(b.index, a.index, "the page templates must match");
console.log(`Same image and page. Control: ${a.count} pieces of up to ${a.piece} bytes. Candidate: ${b.count} pieces of up to ${b.piece} bytes.`);
