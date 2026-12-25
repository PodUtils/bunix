// SPDX-License-Identifier: 0BSD
// Run the publisher twice with one layer and different piece sizes. Keep all assets in a local directory.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { sha256 } from "../../deploy/content.mjs";
import { pieceName } from "../src/release.ts";

const root = mkdtempSync(join(tmpdir(), "keep-layer-"));
const site = join(root, "site"), store = join(root, "assets"), bin = join(root, "bin");
const build = "0123456789ab";

function existingLayer(siteDir) {
	const { release } = JSON.parse(readFileSync(join(siteDir, "site.json"), "utf8"));
	const { parts } = JSON.parse(readFileSync(join(siteDir, "c", release, "release.json"), "utf8"));
	const [name, part] = Object.entries(parts).filter(([, p]) => p.role === "layer" && p.piece === 2 ** 20)
		.sort(([, a], [, b]) => a.bytes - b.bytes)[0] ?? [];
	assert.ok(part, "the public release has a layer in 1 MiB pieces");
	const data = Buffer.concat(part.files.map(file => readFileSync(join(siteDir, "c", name, file))));
	assert.equal(sha256(data), name);
	console.log("Public layer", name, data.length, "bytes in", part.files.length, "pieces");
	return data;
}
const bytes = process.argv[2] ? existingLayer(process.argv[2]) : Buffer.alloc(4 * 2 ** 20 + 128, 42);
const digest = sha256(bytes);
const put = (file, data) => {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, data);
};

function makeSite(piece) {
	const layer = join(site, "c", digest), files = [];
	rmSync(layer, { recursive: true, force: true });
	for (let at = 0; at < bytes.length; at += piece) {
		const file = pieceName(at / piece, piece);
		files.push(file);
		put(join(layer, file), bytes.subarray(at, at + piece));
	}
	const manifest = JSON.stringify({ parts: { [digest]: { role: "layer", bytes: bytes.length, files, piece } } });
	const release = sha256(manifest);
	put(join(site, "c", release, "release.json"), manifest);
	put(join(site, "site.json"), JSON.stringify({ build, release, shell: ["./"] }));
	put(join(site, "index.html"), `<script src="p/${build}/app.js"></script>`);
	put(join(site, "p", build, "app.js"), "0");
	put(join(site, "sw.js"), build + " " + JSON.stringify({ [`p/${build}/app.js`]: sha256("0") }));
}

function keep(piece, run, description) {
	makeSite(piece);
	const result = spawnSync(process.execPath, ["--import", join(root, "read.mjs"), resolve("deploy/keep.mjs"), site, join(root, "sources"), String(run)], {
		encoding: "utf8", env: { ...process.env, PATH: bin + delimiter + process.env.PATH, REVIEW_STORE: store },
	});
	console.log(description, "exit", result.status, result.stderr.trim());
	assert.equal(result.status, 0, description);
}

try {
	mkdirSync(store);
	put(join(root, "sources", "SOURCES.md"), "Test data.");
	put(join(root, "read.mjs"), `import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
globalThis.fetch = async url => new Response(readFileSync(join(process.env.REVIEW_STORE, basename(new URL(url).pathname))));`);
	put(join(bin, "gh"), `#!/usr/bin/env node
import fs from "node:fs"; import path from "node:path"; import crypto from "node:crypto";
const asset = process.env.REVIEW_STORE, args = process.argv.slice(2);
if (args[0] === "api" && args[1].includes("/tags/")) console.log("1");
else if (args[0] === "api" && args.includes("--paginate")) {
	for (const [i, name] of fs.readdirSync(asset).entries()) {
		const digest = crypto.createHash("sha256").update(fs.readFileSync(path.join(asset, name))).digest("hex");
		console.log("2026-01-01", name, "uploaded", i + 1, "sha256:" + digest);
	}
} else if (args[0] === "release" && args[1] === "upload") {
	const file = args.at(-1);
	fs.copyFileSync(file, path.join(asset, path.basename(file)), fs.constants.COPYFILE_EXCL);
} else process.exit(64);`);
	chmodSync(join(bin, "gh"), 0o755);
	keep(2 ** 20, 1, "First release at 1 MiB");
	keep(2 ** 20, 1, "Repeat at 1 MiB");
	keep(4 * 2 ** 20, 2, "Next release at 4 MiB");
} finally {
	rmSync(root, { recursive: true, force: true });
}
