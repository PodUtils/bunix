#!/usr/bin/env node
// SPDX-License-Identifier: 0BSD
// The inputs of the build that come from outside. inputs.lock.json is the one
// place that names them, each with a commit or a SHA-256.
//
//   node scripts/inputs.mjs get [unkernel|zig|site|podrelay|podnet|NAME]...   (default: all but NAME)
//        fetch and check, into .work: the source of the SDK, zig, and the
//        kernel and the image for the site (.work/inputs)
//   node scripts/inputs.mjs check
//        the other files of the repository name the same podcrates
//   node scripts/inputs.mjs put DIR
//        put the files of DIR into the release `testing` and into the lock
//        file. It scans them for private names first, an erofs image too
//        (FSCK_EROFS=/path/fsck.erofs; SCANNED="NAME...": files that a person
//        has read). It needs gh. In the release a file has
//        its hash in its name (`asset` in the lock file), so nothing is
//        replaced, and older commits still build.
//   node scripts/inputs.mjs layers SYSTEM RUN ARTIFACT
//        the programs of a system as layers, from this run of features.yml: it
//        gets the artifact and puts each selection and its disks into the
//        release and into the lock file, with their origin
//
// `release.site` of the lock file says which files the site is made of: the
// kernel, the image, the files `beside` it, and the translated code (`packs`,
// `packAbi`). `systems` has the others beside Debian: { "alpine": "FILE.erofs" },
// with FILE.json next to it; each has a directory in app/systems/, and setup
// shows them in this order. `layers` has for a system each file of its layers
// and its name in the release: { "debian": { "desktop.erofs": "debian-desktop.erofs" } }.
// scripts/cloud-env.sh gives all to app/build.sh.
// Another system is a change of the lock file only.
// Exit codes: 0 done, 1 a step failed, 2 a checksum is wrong, 64 usage.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, createReadStream, createWriteStream, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const root = resolve(import.meta.dirname, ".."), work = join(root, ".work"), LOCK = join(root, "inputs.lock.json");
const REPO = "PodUtils/bunix";
const lock = JSON.parse(readFileSync(LOCK, "utf8")), NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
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
	// Our own copy first, then the other place, in turns. A host that sends nothing must not hold up a build.
	const from = [f.mirror, url].filter(Boolean);
	for (let n = 1; ; n++) {
		try {
			const r = await fetch(from[(n - 1) % from.length], { signal: AbortSignal.timeout(180_000) });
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
	/** The program of the guest for `bunix-share`, for net/test/share.test.ts. net/guest/bunix-share names the same one. */
	async podnet() {
		const f = lock.files["podnet-x86_64-unknown-linux-musl"], path = join(work, "podnet");
		await fetchFile(f.url, path, f);
		chmodSync(path, 0o755);
	},
	async site() {
		const { kernel, image, packs = [], packAbi } = lock.release.site, dir = join(work, "inputs"), at = join(dir, "packs"), more = others();
		for (const n of siteFiles()) await release(n);
		const set = { UNKERNEL_WASM: kernel, IMAGE: image, ...Object.fromEntries(more.map(([id, n]) => [`IMAGE_${id.toUpperCase().replaceAll("-", "_")}`, n])) };
		rmSync(at, { recursive: true, force: true });
		if (packs.length) {
			mkdirSync(at);
			for (const n of packs) copyFileSync(join(dir, n), join(at, n));
			writeFileSync(join(at, "abi.txt"), `${packAbi}\n`);
			set.PACKS = "packs";
		}
		rmSync(join(dir, "layers"), { recursive: true, force: true });
		for (const [id, files] of layered()) {
			mkdirSync(join(dir, "layers", id), { recursive: true });
			for (const [n, name] of Object.entries(files)) linkSync(join(dir, name), join(dir, "layers", id, n));
			set.LAYERS = "layers";
		}
		// For scripts/cloud-env.sh. A value that is set already stays.
		const systems = more.length ? `: "\${SYSTEMS:=${["debian", ...more.map(([id]) => id)].map((id) => `$_bunix_root/app/systems/${id}`).join(":")}}"\nexport SYSTEMS\n` : "";
		writeFileSync(join(dir, "site.sh"), systems + Object.entries(set).map(([k, n]) => `: "\${${k}:=$_bunix_in/${n}}"\nexport ${k}\n`).join("") + (packs.length ? `: "\${PACK_ABI:=${packAbi}}"\nexport PACK_ABI\n` : ""));
	},
};
/** The systems beside Debian: [id, image]. */
const others = () => Object.entries(lock.release.site.systems ?? {});
/** The systems with layers: [id, { file: its name in the release }]. */
const layered = () => Object.entries(lock.release.site.layers ?? {});
/** All files that the site is made of. */
function siteFiles() {
	const { kernel, image, beside = [], packs = [] } = lock.release.site;
	return [kernel, image, ...beside, ...packs, ...others().flatMap(([, n]) => [n, n.replace(/\.erofs$/, ".json")]), ...layered().flatMap(([, files]) => Object.values(files))];
}
async function release(name) {
	const f = lock.release.files[name];
	if (!f) fail(`inputs.lock.json has no ${name}`, 64);
	mkdirSync(join(work, "inputs"), { recursive: true });
	await fetchFile(`${lock.release.url}/${f.asset ?? name}`, join(work, "inputs", name), f);
}

function check() {
	const { tag, commit } = lock.git.podcrates, wants = {
		"scripts/session-start.sh": `pin=${commit}\n`, "crates/bunix-todo/Cargo.toml": `podcrates", tag = "${tag}"`,
		"Cargo.lock": `podcrates?tag=${tag}#${commit}`, ".github/workflows/issue-sync.yml": `issue-sync.yml@${commit} # ${tag}\n    with:\n      podcrates_ref: ${tag}\n`,
	};
	if (!lock.files["podrelay-x86_64-unknown-linux-musl"].url.includes(`/${tag}/`)) fail(`podrelay is not of podcrates ${tag}`);
	const podnet = lock.files["podnet-x86_64-unknown-linux-musl"], share = readFileSync(join(root, "net/guest/bunix-share"), "utf8");
	if (!share.includes(`SUM_x86_64=${podnet.sha256}\n`) || !podnet.url.includes(`/${/^VERSION=(.+)$/m.exec(share)?.[1]}/`)) fail("net/guest/bunix-share names another podnet than inputs.lock.json");
	const bad = Object.entries(wants).filter(([f, text]) => !readFileSync(join(root, f), "utf8").replaceAll("\r", "").includes(text)).map(([f]) => f);
	const { packs = [], packAbi } = lock.release.site;
	for (const [id] of others()) if (!/^[a-z][a-z0-9-]*$/.test(id) || !existsSync(join(root, "app/systems", id, "system.json"))) fail(`inputs.lock.json names the system ${id}, and app/systems/ has no such one`);
	for (const n of siteFiles()) if (!lock.release.files[n]) fail(`the site needs ${n}, and inputs.lock.json has no such file`);
	if (packs.length ? !/^[0-9a-f]{16}$/.test(packAbi) : packAbi) fail("packAbi of inputs.lock.json does not agree with packs");
	if (Object.keys(lock.release.files).some((n) => !NAME.test(n))) fail("inputs.lock.json has a bad name of a file");
	if (bad.length) fail(`inputs.lock.json names podcrates ${tag} (${commit}), and these files do not: ${bad.join(", ")}`);
}

/** The files of a run of features.yml that the site needs: each selection, and the disks that it names. */
async function layers(system, id, artifact) {
	const dir = mkdtempSync(join(tmpdir(), "layers-")), out = mkdtempSync(join(tmpdir(), "layers-"));
	process.on("exit", () => { for (const d of [dir, out]) rmSync(d, { recursive: true, force: true }); });
	run("gh", ["run", "download", id, "--repo", REPO, "--name", artifact, "--dir", dir]);
	const need = {}, name = (n) => `${system}-${n.replaceAll("+", "_")}`;
	for (const n of readdirSync(dir).filter((n) => n.endsWith(".json"))) {
		const s = JSON.parse(readFileSync(join(dir, n), "utf8"));
		if (s.schema !== "podos-selection-1" || s.system !== system) continue;
		need[n] = name(n);
		for (const l of s.layers) {
			if (await sha256(join(dir, `${l.name}.erofs`)) !== l.sha256) fail(`${l.name}.erofs is not the one of ${n}`, 2);
			need[`${l.name}.erofs`] = name(`${l.name}.erofs`);
		}
	}
	if (!Object.keys(need).length) fail(`the artifact ${artifact} of run ${id} has no selection for ${system}`);
	// The package of the desktop, from the same files as its layer: for a Linux that is there already (app/src/setup/bring.ts).
	const deb = "bunix-desktop.deb";
	if (existsSync(join(dir, deb)) && need["desktop.erofs"]) for (const n of [deb, deb.replace(/deb$/, "version")]) need[n] = `${system}-${n}`;
	for (const [n, as] of Object.entries(need)) linkSync(join(dir, n), join(out, as));
	const { site, files } = lock.release, old = Object.values(site.layers?.[system] ?? {});
	(site.layers ??= {})[system] = Object.fromEntries(Object.entries(need).sort(([a], [b]) => (a < b ? -1 : 1)));
	await put(out, { repo: REPO, run: Number(id), artifact });
	for (const n of old) if (!siteFiles().includes(n)) delete files[n];
	writeFileSync(LOCK, `${JSON.stringify(lock, null, "\t")}\n`);
}

/** What has programs in it, so it names the run that made it (scripts/origin.mjs). */
const BINARY = /\.(erofs|deb)$/;

async function put(from, origin = null) {
	if (!lock.release.url.endsWith("/testing")) fail("the inputs are not in the release testing: its files never change");
	const names = readdirSync(from).filter((n) => n !== "SHA256SUMS" && statSync(join(from, n)).isFile()).sort();
	if (!names.length || names.some((n) => !NAME.test(n))) fail(`no files, or a bad name, in ${from}`);
	const tmp = mkdtempSync(join(tmpdir(), "inputs-"));
	process.on("exit", () => { spawnSync("chmod", ["-R", "u+w", tmp]); rmSync(tmp, { recursive: true, force: true }); });
	mkdirSync(join(tmp, "x"));
	// What is compressed is opened for the scan of private names.
	for (const n of names) {
		if (n.endsWith(".erofs")) run(process.env.FSCK_EROFS ?? "fsck.erofs", [`--extract=${join(tmp, "x", n)}`, join(from, n)], { stdio: ["ignore", "ignore", "inherit"] });
		if (n.endsWith(".deb")) run("dpkg-deb", ["--raw-extract", join(from, n), join(tmp, "x", n)]);
	}
	// An archive of a public commit has nothing new in it: name it in SCANNED after you read its hits.
	const read = (process.env.SCANNED ?? "").split(" ");
	run(process.platform === "win32" ? "python" : "python3", ["-I", join(root, "scripts/private-names.py"), "--files", tmp, ...names.filter((n) => !read.includes(n)).map((n) => join(from, n))]);
	const files = lock.release.files, there = new Set(spawnSync("gh", ["release", "view", "testing", "--repo", REPO, "--json", "assets", "--jq", ".assets[].name"], { encoding: "utf8" }).stdout.split("\n"));
	for (const n of names) {
		const sum = await sha256(join(from, n)), size = statSync(join(from, n)).size;
		if (files[n]?.sha256 === sum) {
			if (origin && BINARY.test(n)) files[n].origin = origin;
			continue;
		}
		const asset = `${sum.slice(0, 12)}-${n}`;
		files[n] = { sha256: sum, size, asset, ...(origin && BINARY.test(n) ? { origin } : {}) };
		if (there.has(asset)) continue;
		copyFileSync(join(from, n), join(tmp, asset));
		run("gh", ["release", "upload", "testing", "--repo", REPO, join(tmp, asset)]);
	}
	lock.release.files = Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1)));
	writeFileSync(LOCK, `${JSON.stringify(lock, null, "\t")}\n`);
	console.log(`inputs: ${names.join(" ")}. Set release.site, take out what no longer has a use, and commit inputs.lock.json.`);
}

const [what, ...args] = process.argv.slice(2);
if (what === "get") {
	mkdirSync(work, { recursive: true });
	for (const a of args.length ? args : Object.keys(STEPS)) await (STEPS[a] ? STEPS[a]() : release(a));
} else if (what === "check") check();
else if (what === "put" && args.length === 1) await put(resolve(args[0]));
else if (what === "layers" && args.length === 3 && /^[a-z][a-z0-9-]*$/.test(args[0]) && /^\d+$/.test(args[1])) await layers(...args);
else {
	console.error(readFileSync(import.meta.filename, "utf8").split("\n").slice(2, 31).map((l) => l.replace(/^\/\/ ?/, "")).join("\n"));
	process.exit(64);
}
