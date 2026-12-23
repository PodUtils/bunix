// SPDX-License-Identifier: 0BSD
// The rules of a deployment (which releases and builds go up), and the store:
// what is there must be right, and a full store must not take a half.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, afterEach, mock, test } from "node:test";
// @ts-expect-error: the module has no types.
import { checkPart, Fault, pack, restore, restorePage, restoreSite, restoreVersion, sha256, versionsOf, wanted } from "../content.mjs";

const root = mkdtempSync(join(tmpdir(), "publish-test-"));
after(() => rmSync(root, { recursive: true, force: true }));
afterEach(() => mock.restoreAll());
const put = (at: string, b: string | Buffer) => { mkdirSync(join(at, ".."), { recursive: true }); writeFileSync(at, b); };
const fault = (says: RegExp) => (e: Error) => e instanceof Fault && says.test(e.message);

// --- which releases and builds ---------------------------------------------

const A = "a".repeat(64), B = "b".repeat(64), C = "c".repeat(64), names = [`release-${C}.json`, `release-${B}.json`, `release-${A}.json`, ...["1", "2", "3", "4"].map((n) => `page-${n}.tar`)];
const site = { release: C, build: "3" }, up = { release: A, build: "1" };

test("a release that is only in the store does not go public", () => {
	assert.deepEqual(wanted(names, site, up, { releases: [A], builds: ["1"] }, 2), { releases: [C, A], builds: ["3", "1"] });
});
test("a host with no list gets all of the store", () => {
	assert.deepEqual(wanted(names, site, null, null, 2), { releases: [C, B, A], builds: ["3"] });
});
test("the last builds stay, the newest first, and only so many", () => {
	assert.deepEqual(wanted(names, site, { release: A, build: "4" }, { releases: [A], builds: ["4", "2", "1"] }, 2).builds, ["3", "4", "2"]);
});
for (const [what, n, s, u, l, says] of [
	["the new release is not in the store", names.slice(1), site, up, { releases: [A], builds: ["1"] }, /run keep\.yml/],
	["a public release is not in the store", names.filter((f) => !f.includes(A)), site, up, { releases: [A], builds: ["1"] }, /is up, and the store does not have it/],
	["the scripts of the build that is up are not in the store", names.filter((f) => f !== "page-1.tar"), site, up, { releases: [A], builds: ["1"] }, /scripts of the build 1/],
] as const) test(`refused: ${what}`, () => { assert.throws(() => wanted(n, s, u, l, 2), fault(says)); });

const ver = (protocol: number, n: string, run = 1) => ({ protocol, build: n.repeat(12), release: n.repeat(64), run });
const release = (protocol: number) => ({ system: "x", systems: { x: { protocol } } });
const fresh = (n: string) => ({ build: n.repeat(12), release: n.repeat(64) });
test("the versions: the new one, and the newest one of each other protocol", () => {
	assert.deepEqual(versionsOf(fresh("d"), release(2), 9, { versions: [ver(1, "a"), ver(0, "b")] }), [ver(2, "d", 9), ver(1, "a"), ver(0, "b")]);
	assert.deepEqual(versionsOf(fresh("d"), release(1), "9", { versions: [ver(2, "c"), ver(1, "a")] }), [ver(1, "d", 9), ver(2, "c")], "the way back keeps the newer one");
	assert.equal(versionsOf(fresh("d"), release(2), 9, { releases: [] })[1].build, "2c04b9e8b96d", "a list of the time before versions");
	assert.throws(() => versionsOf(fresh("d"), release(2), undefined, null), fault(/not complete/));
	assert.throws(() => versionsOf(fresh("d"), release(2), 9, { versions: [{ ...ver(1, "a"), build: "../x" }] }), fault(/not complete/));
});

// --- from the store --------------------------------------------------------

/** The store answers with these files. */
function store(files: Record<string, Buffer | string>): void {
	mock.method(globalThis, "fetch", async (url: string) => {
		const f = files[String(url).split("/").at(-1)!];
		return f === undefined ? new Response(null, { status: 404 }) : new Response(new Uint8Array(Buffer.from(f)));
	});
}
function tar(name: string, files: Record<string, string>, of: string): Buffer {
	const dir = join(root, name);
	for (const [f, b] of Object.entries(files)) put(join(dir, f), b);
	// A relative name: the tar of Windows takes C: for a host.
	pack(dir, of, `../${name}.tar`);
	return readFileSync(join(root, `${name}.tar`));
}

test("the same image in other pieces: each release gets its own files", async () => {
	const to = join(root, "pieces/c"), cache = join(root, "pieces/cache"), d = sha256("abcd"), old = { role: "image", files: ["left", "right"], bytes: 4 };
	put(join(to, d, "whole"), "abcd");
	const text = JSON.stringify({ parts: { [d]: old } });
	store({ [`release-${sha256(text)}.json`]: text, [`part-${d}.tar`]: tar("pieces-tar", { [`${d}/left`]: "ab", [`${d}/right`]: "cd" }, d) });
	await restore(sha256(text), to, cache);
	checkPart(to, d, old);
	assert.equal(readFileSync(join(to, d, "whole"), "utf8"), "abcd");
	assert.deepEqual(readdirSync(cache), [d]);
});
test("a page archive of another build is refused", async () => {
	const build = "0123456789ab", other = "111111111111", dir = join(root, "other");
	store({ [`page-${build}.tar`]: tar("other-tar", { [`${other}/app.js`]: "x" }, other) });
	await assert.rejects(restorePage(build, dir), fault(/not what its name says/));
	assert.ok(!existsSync(join(dir, "p")));
});
test("the way back: the site of an earlier run and its release", async () => {
	const dir = join(root, "back"), d = sha256("one"), text = JSON.stringify({ parts: { [d]: { role: "image", files: ["1k-0000"], bytes: 3 } } });
	store({
		"site-7.tar": tar("back-site", { "index.html": "old", "site.json": JSON.stringify({ release: sha256(text) }) }, "."),
		[`release-${sha256(text)}.json`]: text, [`part-${d}.tar`]: tar("back-part", { [`${d}/1k-0000`]: "one" }, d),
	});
	await restoreSite("7", dir, join(root, "back-cache"));
	assert.equal(readFileSync(join(dir, "index.html"), "utf8"), "old");
	assert.equal(readFileSync(join(dir, "c", d, "1k-0000"), "utf8"), "one");
});

test("the page of an old version: no service worker, no way to open a file, and only the right build", async () => {
	const v = ver(1, "a", 7), dir = join(root, "old-page"), files = { "index.html": "<head></head>", "sw.js": "x", "site.json": JSON.stringify({ build: v.build, release: v.release }), [`p/${v.build}/app.js`]: "app" };
	store({ "site-7.tar": tar("old-page-site", files, ".") });
	await restoreVersion(v, dir);
	assert.deepEqual(readdirSync(join(dir, "v", v.build)).sort(), ["index.html", "p", "site.json"]);
	assert.match(readFileSync(join(dir, "v", v.build, "index.html"), "utf8"), /#open-saved.*display: none/);
	await assert.rejects(restoreVersion({ ...v, build: "b".repeat(12) }, dir), fault(/is build a{12}/));
});

// --- into the store --------------------------------------------------------

/** A gh that keeps the store in a file. It has the calls of keep.mjs only. */
const GH = `const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto");
const a = process.argv.slice(2), at = process.env.STORE, s = JSON.parse(fs.readFileSync(at, "utf8"));
const save = () => fs.writeFileSync(at, JSON.stringify(s));
if (a.includes("DELETE")) { s.files = s.files.filter((f) => String(f.no) !== a.at(-1).split("/").at(-1)); save(); }
else if (a[0] === "api" && a[1].includes("/tags/")) console.log(1);
else if (a[0] === "api") for (const f of s.files) console.log("2026-01-01T00:00:00Z", f.name, f.state, f.no, f.digest);
else {
	const name = path.basename(a.at(-1));
	if (s.files.length >= 1000 || s.files.some((f) => f.name === name)) process.exit(1);
	s.files.push({ name, state: "uploaded", no: s.next++, digest: "sha256:" + crypto.createHash("sha256").update(fs.readFileSync(a.at(-1))).digest("hex") });
	save();
}`;
type Asset = { name: string; state: string; no: number; digest: string };
function keep(name: string, files: Asset[]): { code: number | null; says: string; now: Asset[]; again: () => number | null } {
	const dir = join(root, name), build = "0123456789ab", d = sha256("one"), text = JSON.stringify({ parts: { [d]: { role: "image", bytes: 3, files: ["1k-0000"] } } }), release = sha256(text);
	put(join(dir, "in/c", d, "1k-0000"), "one");
	put(join(dir, "in/c", release, "release.json"), text);
	put(join(dir, "in/p", build, "app.js"), "app");
	put(join(dir, "in/index.html"), `<script src="p/${build}/app.js">`);
	put(join(dir, "in/sw.js"), build);
	put(join(dir, "in/site.json"), JSON.stringify({ build, release, shell: ["./"] }));
	for (const f of ["SOURCES.md", "source-a.tar.gz", "config-a", "other"]) put(join(dir, "sources", f), f);
	put(join(dir, "gh.cjs"), GH);
	put(join(dir, "bin/gh"), `#!/bin/sh\nexec "${process.execPath}" "${join(dir, "gh.cjs")}" "$@"\n`);
	spawnSync("chmod", ["+x", join(dir, "bin/gh")]);
	put(join(dir, "store.json"), JSON.stringify({ next: 5000, files }));
	const go = () => spawnSync(process.execPath, [join(import.meta.dirname, "../keep.mjs"), join(dir, "in"), join(dir, "sources"), "7"], { encoding: "utf8", env: { ...process.env, PATH: `${join(dir, "bin")}${delimiter}${process.env.PATH}`, STORE: join(dir, "store.json") } });
	const r = go();
	return { code: r.status, says: r.stderr, now: JSON.parse(readFileSync(join(dir, "store.json"), "utf8")).files, again: () => go().status };
}
const asset = (name: string, state = "uploaded", no = 1): Asset => ({ name, state, no, digest: `sha256:${"0".repeat(64)}` });
// The gh of this test is a shell script.
const posix = { skip: process.platform === "win32" };

test("keep: all files go in, the manifest is last, and a second time changes nothing", posix, () => {
	const r = keep("all", []);
	assert.equal(r.code, 0, r.says);
	assert.deepEqual(r.now.map((f) => f.name.replace(/[0-9a-f]{12,}/, "X")), ["part-X.tar", "page-X.tar", "site-7.tar", "source-a.tar.gz", "config-a-X", "SOURCES-X.md", "release-X.json"]);
	assert.equal(r.again(), 0);
});
test("keep: another kernel has another configuration with the same name", posix, () => {
	const r = keep("config", [asset("config-a"), asset("config-a-000000000000")]);
	assert.equal(r.code, 0, r.says);
	assert.equal(r.now.filter((f) => f.name.startsWith("config-a")).length, 3);
});
test("keep: a store with no space for all takes nothing", posix, () => {
	const r = keep("full", Array.from({ length: 995 }, (_, i) => asset(`source-${i}`)));
	assert.equal(r.code, 1);
	assert.match(r.says, /takes 1000/);
	assert.equal(r.now.length, 995);
});
test("keep: an upload that broke is made again", posix, () => {
	const r = keep("broken", [asset("page-0123456789ab.tar", "starter", 42)]);
	assert.equal(r.code, 0, r.says);
	assert.deepEqual(r.now.filter((f) => f.name.startsWith("page-")).map((f) => f.state), ["uploaded"]);
	assert.ok(!r.now.some((f) => f.no === 42));
});
test("keep: a file with the right name and other bytes stops all", posix, () => {
	const r = keep("wrong", [asset("page-0123456789ab.tar")]);
	assert.equal(r.code, 1);
	assert.match(r.says, /other bytes/);
	assert.equal(r.now.length, 1);
});
