// SPDX-License-Identifier: 0BSD
// The content of each release that was ever public. A machine of a user stays
// with its release, so its files must stay on the host, whoever publishes.
//
// The store is the GitHub release `content` of this repository. Its files are
// only added, never replaced or removed:
//
//   release-DIGEST.json   the manifest of a release
//   part-DIGEST.tar       the files of one part of it, as in c/DIGEST/
//   page-BUILD.tar        the scripts of one build of the page, as in p/BUILD/
//   site-RUN.tar          the tested site of one run of site.yml without c/, to
//                         go back to it (publish-site.sh --back RUN)
//   source-*, SOURCES-*, config-NAME-HASH   the source of the GPL parts
//
// The host has releases.json, for the page and for a person who looks:
//   { "format": 1, "releases": [DIGEST, ...], "builds": [BUILD, ...],
//     "images": { IMAGE_DIGEST: RELEASE_DIGEST, ... },
//     "versions": [{ "protocol", "build", "release", "run" }, ...] }, the newest first.
// `releases` is what was ever public; the store can also have a release that did
// not pass its last check. `images` names the newest release of each image: the
// page finds the release of a saved file with it. `versions` has the version
// that is up, and for each other protocol of page and runtime the newest one.
// Its whole page is at v/BUILD/: a machine that this page cannot start starts
// there, with the page that made it.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const REPO = "PodUtils/bunix", TAG = "content";
export const sha256 = (b) => createHash("sha256").update(b).digest("hex");
export const isDigest = (d) => /^[0-9a-f]{64}$/.test(d);
const URL_OF = (name) => `https://github.com/${REPO}/releases/download/${TAG}/${name}`;

/** The last version before releases.json had `versions`. */
const FIRST = [{ protocol: 1, build: "2c04b9e8b96d", release: "e1448391a3267748018f10e6995951b61db2e40a98a740525acf5490cb796567", run: 51329607326 }];

export class Fault extends Error {}

/** Run a program with no shell. Gives its output. */
export function run(cmd, args, o = {}) {
	const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "inherit"], ...o });
	if (r.status !== 0) throw new Fault(`${cmd} ${args.slice(0, 3).join(" ")}: ${r.error?.message ?? `exit ${r.status}`}`);
	return r.stdout;
}

/** tar with relative names: it takes C: in a name for a host. The same files give the same bytes. */
export function pack(dir, name, to, ...more) {
	run("tar", ["--sort=name", "--mtime=@0", "--owner=0", "--group=0", "--numeric-owner", ...more, "-cf", to, name], { cwd: dir });
}
export function unpack(bytes, dir) {
	mkdirSync(dir, { recursive: true });
	run("tar", ["-xf", "-"], { cwd: dir, input: bytes, stdio: ["pipe", "pipe", "inherit"] });
}

/** Compare the files of one part with its digest. `dir` is the c/ of a site. */
export function checkPart(dir, digest, p) {
	const files = p.files.map((f) => {
		const at = join(dir, digest, f);
		if (!/^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(f) || !existsSync(at)) throw new Fault(`c/${digest}/${f} is missing`);
		return readFileSync(at);
	});
	// A part of one file or of pieces has the hash of all its bytes; a part of several files has the hash of the list of their hashes (app/pack.ts).
	const whole = createHash("sha256");
	for (const b of files) whole.update(b);
	const list = sha256(p.files.map((f, i) => `${sha256(files[i])}  ${f}\n`).sort().join(""));
	if (whole.digest("hex") !== digest && list !== digest) throw new Fault(`the ${p.role} ${digest.slice(0, 12)} is not the content of its files`);
	if (files.reduce((n, b) => n + b.length, 0) !== p.bytes) throw new Fault(`the ${p.role} ${digest.slice(0, 12)} has another size`);
}

/** The manifest of a release in the c/ of a site, compared with its digest. */
export function manifest(dir, digest) {
	const at = join(dir, digest, "release.json");
	if (!isDigest(digest) || !existsSync(at)) throw new Fault(`the manifest ${digest} is missing`);
	const text = readFileSync(at);
	if (sha256(text) !== digest) throw new Fault(`the manifest ${digest.slice(0, 12)} is damaged`);
	return JSON.parse(text);
}

/**
 * A site that the build made: each file that a visit needs is there, and the
 * release has the content that it names. What is in no release goes away.
 */
export function checkSite(dir) {
	const site = JSON.parse(readFileSync(join(dir, "site.json"), "utf8")), release = manifest(join(dir, "c"), site.release);
	for (const [d, p] of Object.entries(release.parts)) checkPart(join(dir, "c"), d, p);
	for (const f of ["sw.js", ...site.shell.map((s) => (s === "./" ? "index.html" : s))]) {
		if (!existsSync(join(dir, f)) || !readFileSync(join(dir, f)).length) throw new Fault(`the page needs ${f}, and the site does not have it`);
	}
	if (!readFileSync(join(dir, "sw.js"), "utf8").includes(site.build) || !readFileSync(join(dir, "index.html"), "utf8").includes(`p/${site.build}/`)) throw new Fault("the page, its service worker and site.json are of different builds");
	for (const d of readdirSync(join(dir, "c"))) if (d !== site.release && !release.parts[d]) rmSync(join(dir, "c", d), { recursive: true });
	return { site, release };
}

/** The SHA-256 of each file in the store, as GitHub gives it. inventory() fills it. */
const sums = new Map();
/** All files in the store, the newest first. An upload that broke has another state than "uploaded". */
export function inventory() {
	const id = run("gh", ["api", `repos/${REPO}/releases/tags/${TAG}`, "--jq", ".id"]).trim();
	const all = run("gh", ["api", "--paginate", `repos/${REPO}/releases/${id}/assets?per_page=100`, "--jq", '.[] | [.created_at, .name, .state, .id, .digest // "-"] | join(" ")']);
	const files = all.split("\n").filter(Boolean).sort().reverse().map((l) => l.split(" ")).map(([, name, state, no, digest]) => ({ name, state, no, digest: digest.replace("sha256:", "") }));
	for (const f of files) if (isDigest(f.digest)) sums.set(f.name, f.digest);
	return files;
}
/** The names of all complete files in the store, the newest first. */
export const stored = () => inventory().filter((a) => a.state === "uploaded").map((a) => a.name);

/**
 * What a deployment must have beside the new site: each release that was ever
 * public, and the builds that open tabs can use. `up` and `before` are site.json
 * and releases.json of the host. A release that is only in the store did not
 * pass its last check, so it does not go public; when the host has no list, the
 * store decides.
 */
export function wanted(names, site, up, before, oldBuilds) {
	const inStore = names.map((n) => /^release-([0-9a-f]{64})\.json$/.exec(n)?.[1]).filter(Boolean);
	const known = new Set([site.release, ...[up?.release, ...(before?.releases ?? [])].filter(isDigest)]);
	for (const d of known) if (!inStore.includes(d)) throw new Fault(d === site.release ? `the store does not have the release ${d.slice(0, 12)}: run keep.yml for this site first` : `the release ${d.slice(0, 12)} is up, and the store does not have it`);
	const builds = [...new Set([site.build, up?.build, ...(before?.builds ?? [])].filter(Boolean))].slice(0, 1 + oldBuilds);
	for (const b of builds) if (!names.includes(`page-${b}.tar`)) throw new Fault(`the store does not have the scripts of the build ${b}, and open tabs can need them`);
	return { releases: before ? inStore.filter((d) => known.has(d)) : inStore, builds };
}

export async function download(name) {
	for (let n = 1; ; n++) {
		// The body can break too, so it is in the same try as the answer.
		const r = await fetch(URL_OF(name)).then(async (a) => ({ status: a.status, body: a.ok ? Buffer.from(await a.arrayBuffer()) : null })).catch(() => null);
		if (r?.body && (sums.get(name) ?? sha256(r.body)) === sha256(r.body)) return r.body;
		if (n === 5) throw new Fault(`the store has no ${name}, or GitHub does not give it as it is (${r?.status ?? "no answer"})`);
		await new Promise((done) => setTimeout(done, n * 3000));
	}
}

/** Do some work in a new directory below `at`, and remove it also after a fault. */
async function inTemp(at, work) {
	mkdirSync(at, { recursive: true });
	const tmp = mkdtempSync(join(at, "tmp-"));
	try {
		return await work(tmp);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
}

/**
 * Bring a release from the store into the c/ of a site. `cache` is a c/ on
 * this PC that saves the download; what is damaged there comes again. Gives
 * the manifest.
 */
export async function restore(digest, to, cache) {
	mkdirSync(join(to, digest), { recursive: true });
	writeFileSync(join(to, digest, "release.json"), await download(`release-${digest}.json`));
	const release = manifest(to, digest);
	for (const [d, p] of Object.entries(release.parts)) {
		// The same bytes can be there in other pieces: then this release needs its own files too.
		if (p.files.every((f) => existsSync(join(to, d, f)))) { checkPart(to, d, p); continue; }
		try {
			checkPart(cache, d, p);
		} catch {
			const tar = await download(`part-${d}.tar`);
			await inTemp(cache, (tmp) => {
				unpack(tar, tmp);
				checkPart(tmp, d, p);
				rmSync(join(cache, d), { recursive: true, force: true });
				renameSync(join(tmp, d), join(cache, d));
			});
		}
		mkdirSync(join(to, d), { recursive: true });
		for (const f of p.files) writeFileSync(join(to, d, f), readFileSync(join(cache, d, f)));
		checkPart(to, d, p);
	}
	return release;
}

/** The versions whose page stays: the new one, and for each other protocol the newest one that was up. */
export function versionsOf(site, release, no, before) {
	const own = { protocol: release.systems[release.system].protocol, build: site.build, release: site.release, run: Number(no) }, old = before?.versions ?? FIRST;
	for (const v of [own, ...old]) if (!Number.isSafeInteger(v.protocol) || !/^[0-9a-f]{12}$/.test(v.build) || !isDigest(v.release) || !(Number.isSafeInteger(v.run) && v.run > 0)) throw new Fault(`a version of the site is not complete: ${JSON.stringify(v)}`);
	return [own, ...old.filter((v) => v.protocol !== own.protocol)];
}

/** What releases.json says. `all` has [digest, manifest] of each release, the newest first. */
export function list(all, builds, versions) {
	const images = {};
	for (const [digest, release] of all) for (const s of Object.values(release.systems ?? {})) images[s.image] ??= digest;
	return { format: 1, releases: all.map(([d]) => d), builds, images, versions };
}

/**
 * Bring files of the page from the store: the scripts of an old build into
 * p/ (a tab that is open can ask for them), or a whole old site.
 */
async function bring(name, dir, good) {
	const tar = await download(name);
	await inTemp(tmpdir(), (tmp) => {
		unpack(tar, tmp);
		const all = readdirSync(tmp, { recursive: true }).map((f) => f.replaceAll("\\", "/"));
		if (all.some((f) => { const s = lstatSync(join(tmp, f)); return !s.isDirectory() && !s.isFile(); }) || !good(all)) throw new Fault(`${name} in the store is not what its name says`);
		cpSync(tmp, dir, { recursive: true });
	});
}

export async function restorePage(build, dir) {
	if (!/^[0-9a-f]{12}$/.test(build)) throw new Fault(`${build} is not the name of a build`);
	if (!existsSync(join(dir, "p", build))) await bring(`page-${build}.tar`, join(dir, "p"), (all) => all.includes(`${build}/app.js`) && all.every((f) => f === build || f.startsWith(`${build}/`)));
}

/** The tested site of an earlier run, with its release from the store. */
export async function restoreSite(no, dir, cache) {
	if (!/^[0-9]+$/.test(no)) throw new Fault(`${no} is not the number of a run`);
	await bring(`site-${no}.tar`, dir, (all) => all.includes("site.json") && !all.some((f) => f === "c" || f.startsWith("c/")));
	await restore(JSON.parse(readFileSync(join(dir, "site.json"), "utf8")).release, join(dir, "c"), cache);
}

/**
 * The page of an old version at v/BUILD/. Its content is the common one
 * (_redirects). It has no service worker: that would remove the caches of the
 * page that is up.
 */
export async function restoreVersion(v, dir) {
	const at = join(dir, "v", v.build);
	await bring(`site-${v.run}.tar`, at, (all) => all.includes("site.json") && all.includes("index.html") && !all.some((f) => f === "c" || f.startsWith("c/")));
	const site = JSON.parse(readFileSync(join(at, "site.json"), "utf8"));
	if (site.build !== v.build || site.release !== v.release) throw new Fault(`the site of run ${v.run} is build ${site.build}, not ${v.build}`);
	oldPage(at, v.build);
}

/** Make the page of an old version ready for its place at v/BUILD/. */
export function oldPage(at, build) {
	for (const f of ["sw.js", "_headers", "_redirects", "releases.json"]) rmSync(join(at, f), { force: true });
	// The first versions run the scripts of a saved file that somebody opens. A machine that is here does not need this button.
	const page = readFileSync(join(at, "index.html"), "utf8"), whole = page.replace("</head>", "<style>#open-saved, [data-do=open] { display: none !important }</style></head>");
	if (whole === page) throw new Fault(`the page of ${build} has no head`);
	writeFileSync(join(at, "index.html"), whole);
}

/** For v/: only scripts of this site run. The addresses below v/BUILD/ that lead to the common files. The Worker gives relay.json and r/ there. */
export const HEADERS = "/v/*\n  Content-Security-Policy: script-src 'self' blob: 'wasm-unsafe-eval'; object-src 'none'; base-uri 'none'\n";
export const REDIRECTS = "/v/:build/c/* /c/:splat 200\n";
