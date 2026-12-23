#!/usr/bin/env node
// SPDX-License-Identifier: 0BSD
// The inputs of the build that come from outside. inputs.lock.json is the one
// place that names them, each with a commit or a SHA-256.
//
//   node scripts/inputs.mjs get [unkernel|zig|site|podrelay|NAME]...   (default: all but NAME)
//        fetch and check, into .work: the source of the SDK, zig, and the
//        kernel and the image for the site (.work/inputs)
//   node scripts/inputs.mjs check
//        the other files of the repository name the same podcrates
//   node scripts/inputs.mjs put DIR
//        replace the files of DIR in the release `testing` and in the lock
//        file. It scans them for private names first, an erofs image too
//        (FSCK_EROFS=/path/fsck.erofs). It needs gh. Commit the lock file at
//        once: older commits cannot build from replaced files.
//
// `put` works only for the release `testing`. The files of each other release
// never change. Exit codes: 0 done, 1 a step failed, 2 a checksum is wrong,
// 64 usage.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const root = resolve(import.meta.dirname, ".."), work = join(root, ".work"), LOCK = join(root, "inputs.lock.json");
const lock = JSON.parse(readFileSync(LOCK, "utf8"));
/** What the build of the site reads. */
const SITE = ["unkernel.wasm", "web-arm64.erofs", "web-arm64.cmdline", "web-arm64.id"];

function fail(text, code = 1) {
	console.error(`inputs: ${text}`);
	process.exit(code);
}
function run(cmd, args, o = {}) {
	const r = spawnSync(cmd, args, { stdio: ["ignore", "inherit", "inherit"], ...o });
	if (r.status !== 0) fail(`${cmd} ${args[0]}: ${r.error?.message ?? `exit ${r.status}`}`);
	return r;
}
async function sha256(path) {
	const h = createHash("sha256");
	for await (const b of createReadStream(path, { highWaterMark: 1 << 20 })) h.update(b);
	return h.digest("hex");
}
const good = async (path, f) => existsSync(path) && statSync(path).size === f.size && await sha256(path) === f.sha256;

/** Fetch one file with its sum. A file that is there and correct stays. */
async function fetchFile(url, path, f) {
	if (await good(path, f)) return;
	for (let n = 1; ; n++) {
		try {
			const r = await fetch(url);
			if (!r.ok) throw new Error(`HTTP ${r.status}`);
			await pipeline(Readable.fromWeb(r.body), createWriteStream(`${path}.part`));
			break;
		} catch (e) {
			if (n === 5) fail(`${url}: ${e.message}`);
			await new Promise((done) => setTimeout(done, n * 5000));
		}
	}
	if (!await good(`${path}.part`, f)) {
		rmSync(`${path}.part`);
		fail(`${url} is not the file of inputs.lock.json. Was it replaced after this commit?`, 2);
	}
	renameSync(`${path}.part`, path);
	console.log(`inputs: ${path.slice(root.length + 1)}`);
}

const STEPS = {
	unkernel() {
		const { url, commit } = lock.git.unkernel, dir = join(work, "unkernel");
		if (spawnSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout?.trim() === commit) return;
		rmSync(dir, { recursive: true, force: true });
		run("git", ["init", "-q", dir]);
		run("git", ["-C", dir, "fetch", "-q", "--depth", "1", url, commit]);
		run("git", ["-C", dir, "checkout", "-q", "--detach", "FETCH_HEAD"]);
	},
	async zig() {
		const name = "zig-linux-x86_64.tar.xz", f = lock.files[name], dir = join(work, "zig");
		if (existsSync(join(dir, `${f.sha256}.ok`))) return;
		await fetchFile(f.url, join(work, name), f);
		rmSync(dir, { recursive: true, force: true });
		mkdirSync(dir);
		run("tar", ["-xJf", join(work, name), "-C", dir, "--strip-components=1"]);
		writeFileSync(join(dir, `${f.sha256}.ok`), "");
	},
	/** The relay of the pinned podcrates, for net/test/relay.test.ts. */
	async podrelay() {
		const f = lock.files["podrelay-x86_64-unknown-linux-musl"], path = join(work, "podrelay");
		await fetchFile(f.url, path, f);
		chmodSync(path, 0o755);
	},
	async site() {
		for (const n of SITE) await release(n);
	},
};
async function release(name) {
	const f = lock.release.files[name];
	if (!f) fail(`inputs.lock.json has no ${name}`, 64);
	mkdirSync(join(work, "inputs"), { recursive: true });
	await fetchFile(`${lock.release.url}/${name}`, join(work, "inputs", name), f);
}

function check() {
	const { tag, commit } = lock.git.podcrates, wants = {
		"scripts/session-start.sh": `pin=${commit}\n`, "crates/bunix-todo/Cargo.toml": `podcrates", tag = "${tag}"`,
		"Cargo.lock": `podcrates?tag=${tag}#${commit}`, ".github/workflows/issue-sync.yml": `issue-sync.yml@${commit} # ${tag}\n    with:\n      podcrates_ref: ${tag}\n`,
	};
	if (!lock.files["podrelay-x86_64-unknown-linux-musl"].url.includes(`/${tag}/`)) fail(`podrelay is not of podcrates ${tag}`);
	const bad = Object.entries(wants).filter(([f, text]) => !readFileSync(join(root, f), "utf8").replaceAll("\r", "").includes(text)).map(([f]) => f);
	if (bad.length) fail(`inputs.lock.json names podcrates ${tag} (${commit}), and these files do not: ${bad.join(", ")}`);
}

async function put(from) {
	if (!lock.release.url.endsWith("/testing")) fail("the inputs are not in the release testing: its files never change");
	const names = readdirSync(from).filter((n) => n !== "SHA256SUMS" && statSync(join(from, n)).isFile()).sort();
	if (!names.length || names.some((n) => !/^[A-Za-z0-9._-]+$/.test(n))) fail(`no files, or a bad name, in ${from}`);
	const tmp = mkdtempSync(join(tmpdir(), "inputs-"));
	process.on("exit", () => { spawnSync("chmod", ["-R", "u+w", tmp]); rmSync(tmp, { recursive: true, force: true }); });
	for (const n of names) if (n.endsWith(".erofs")) run(process.env.FSCK_EROFS ?? "fsck.erofs", [`--extract=${join(tmp, "x", n)}`, join(from, n)], { stdio: ["ignore", "ignore", "inherit"] });
	run("python3", ["-I", join(root, "scripts/private-names.py"), "--files", from, tmp]);
	const files = lock.release.files;
	for (const n of names) files[n] = { sha256: await sha256(join(from, n)), size: statSync(join(from, n)).size };
	lock.release.files = Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1)));
	const sums = join(tmp, "SHA256SUMS");
	writeFileSync(sums, Object.entries(lock.release.files).map(([n, f]) => `${f.sha256}  ${n}\n`).join(""));
	run("gh", ["release", "upload", "testing", "--repo", "PodUtils/bunix", "--clobber", ...names.map((n) => join(from, n)), sums]);
	writeFileSync(LOCK, `${JSON.stringify(lock, null, "\t")}\n`);
	console.log(`inputs: replaced ${names.join(" ")}. Commit inputs.lock.json now.`);
}

const [what, ...args] = process.argv.slice(2);
if (what === "get") {
	mkdirSync(work, { recursive: true });
	for (const a of args.length ? args : Object.keys(STEPS)) await (STEPS[a] ? STEPS[a]() : release(a));
} else if (what === "check") check();
else if (what === "put" && args.length === 1) await put(resolve(args[0]));
else {
	console.error(readFileSync(import.meta.filename, "utf8").split("\n").slice(2, 21).map((l) => l.replace(/^\/\/ ?/, "")).join("\n"));
	process.exit(64);
}
