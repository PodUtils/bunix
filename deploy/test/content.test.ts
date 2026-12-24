// SPDX-License-Identifier: 0BSD
// What must not go public: a site with a part, a script or a manifest that is
// missing, damaged or of another build.
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
// @ts-expect-error: the module has no types.
import { checkPart, checkSite, Fault, list, sha256 } from "../content.mjs";

const root = mkdtempSync(join(tmpdir(), "content-test-"));
after(() => rmSync(root, { recursive: true, force: true }));

/** A small site with one part of pieces and one of several files. */
function site(name: string): { dir: string; release: string; image: string; scripts: string } {
	const dir = join(root, name), build = "0123456789ab";
	const put = (f: string, b: string) => { mkdirSync(join(dir, f, ".."), { recursive: true }); writeFileSync(join(dir, f), b); };
	const image = sha256("onetwo"), scripts = sha256([`${sha256("a")}  a.js\n`, `${sha256("b")}  b.wasm\n`].sort().join(""));
	put(`c/${image}/1k-0000`, "one");
	put(`c/${image}/1k-0001`, "two");
	put(`c/${scripts}/a.js`, "a");
	put(`c/${scripts}/b.wasm`, "b");
	const text = JSON.stringify({ format: 1, title: name, parts: { [image]: { role: "image", bytes: 6, files: ["1k-0000", "1k-0001"] }, [scripts]: { role: "runtime", bytes: 2, files: ["a.js", "b.wasm"] } } });
	const release = sha256(text);
	put(`c/${release}/release.json`, text);
	put(`p/${build}/app.js`, "app");
	const page = `<script src="p/${build}/app.js">`;
	put("index.html", page);
	put("sw.js", `const BUILD="${build}",LIST=${JSON.stringify({ "./": sha256(page), [`p/${build}/app.js`]: sha256("app") })}`);
	put("site.json", JSON.stringify({ format: 1, build, release, shell: ["./", "site.json", `p/${build}/app.js`, `c/${release}/release.json`] }));
	return { dir, release, image, scripts };
}

test("a good site passes, and content that is in no release goes away", () => {
	const s = site("good"), extra = join(s.dir, "c", "f".repeat(64));
	mkdirSync(extra);
	writeFileSync(join(extra, "x"), "x");
	assert.equal(checkSite(s.dir).site.release, s.release);
	assert.ok(!existsSync(extra) && existsSync(join(s.dir, "c", s.image)));
});

const FAULTS: [string, (s: ReturnType<typeof site>) => void, RegExp][] = [
	["a changed piece", (s) => writeFileSync(join(s.dir, "c", s.image, "1k-0001"), "tww"), /not the content/],
	["a missing piece", (s) => rmSync(join(s.dir, "c", s.image, "1k-0001")), /is missing/],
	["a changed file of a part with several files", (s) => writeFileSync(join(s.dir, "c", s.scripts, "a.js"), "x"), /not the content/],
	["a damaged manifest", (s) => writeFileSync(join(s.dir, "c", s.release, "release.json"), `${readFileSync(join(s.dir, "c", s.release, "release.json"), "utf8")} `), /damaged/],
	["a missing script of the page", (s) => rmSync(join(s.dir, "p/0123456789ab/app.js")), /the page needs p\//],
	["an empty script of the page", (s) => writeFileSync(join(s.dir, "p/0123456789ab/app.js"), ""), /the page needs p\//],
	["no service worker", (s) => rmSync(join(s.dir, "sw.js")), /the page needs sw\.js/],
	["a page that changed after the list of the service worker", (s) => writeFileSync(join(s.dir, "index.html"), `${readFileSync(join(s.dir, "index.html"), "utf8")}<p>Test version`), /\.\/: it changed after sw\.js/],
	["a service worker with no list", (s) => writeFileSync(join(s.dir, "sw.js"), 'const BUILD="0123456789ab"'), /has no list/],
	["the service worker of another build", (s) => writeFileSync(join(s.dir, "sw.js"), 'const BUILD="ba9876543210"'), /different builds/],
];
for (const [name, harm, says] of FAULTS) test(`refused: ${name}`, () => {
	const s = site(name.replaceAll(" ", "-"));
	harm(s);
	assert.throws(() => checkSite(s.dir), (e: Error) => e instanceof Fault && says.test(e.message));
});

test("a part cannot name a file outside its directory", () => {
	const s = site("outside");
	cpSync(join(s.dir, "index.html"), join(s.dir, "c", "x"));
	assert.throws(() => checkPart(join(s.dir, "c"), s.image, { role: "image", bytes: 1, files: ["../x"] }), Fault);
});

test("the list names the newest release of each image", () => {
	const r = (...images: string[]) => ({ systems: Object.fromEntries(images.map((image, i) => [`s${i}`, { image }])) });
	assert.deepEqual(list([["r3", r("b")], ["r2", r("a", "b")], ["r1", r("a", "c")]], ["x"]), { format: 1, releases: ["r3", "r2", "r1"], builds: ["x"], images: { b: "r3", a: "r2", c: "r1" } });
});

test("layer lookup includes the base, shared layers and their order", () => {
	const r = (image: string, layers: string[]) => ({ systems: { test: { image, selections: [{ layers }] } } });
	const all = [["r4", r("b", ["x", "z"])], ["r3", r("a", ["y", "z"])], ["r2", r("a", ["x", "z"])], ["r1", r("a", ["z", "x"])]];
	assert.deepEqual(list(all, []).images, { a: "r3", b: "r4", "b/x/z": "r4", "a/y/z": "r3", "a/x/z": "r2", "a/z/x": "r1" });
});
