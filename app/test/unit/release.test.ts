// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { abiOf, layeredIn, selectionFor, withSelection } from "../../systems/layers.ts";
import { onImage, parseRelease, partsOf, type Ability, type Digest, type Release } from "../../src/release.ts";
import { release } from "./fakes.ts";

test("a machine gets the new kernel, and keeps its image with all that belongs to it", async () => {
	const { release: old } = await release();
	const { release: next } = await release({ kernel: "kernel 2", image: "image 2", runtime: "runtime 2", pack: "pack 2", golden: "golden 2" }, (s) => {
		s.agent = { path: "/new/path", version: 9, limits: { other: 1 } };
		s.cmdline = "new";
		s.restoreAbi = "r2";
		s.packAbi = "abi2";
	});
	const got = onImage(next, old, "test"), s = got.systems.test!, o = old.systems.test!, n = next.systems.test!;
	assert.deepEqual([s.kernel, s.runtime, s.restoreAbi, s.packAbi], [n.kernel, n.runtime, "r2", "abi2"]);
	assert.deepEqual([s.image, s.agent, s.cmdline, s.golden, s.packs], [o.image, o.agent, "", null, o.packs]);
	parseRelease(JSON.stringify(got));
	assert.equal(Object.keys(got.parts).length, 4, "nothing of the new image");
	// The next clean restart finds nothing new.
	assert.equal(onImage(next, got, "test"), got);
	assert.equal(onImage(old, old, "test"), old);
	// What the kernel can do comes from the new one, in both directions. The rest needs both.
	const can = (r: Release, a: Ability[]): Release => ({ ...r, systems: { test: { ...r.systems.test!, abilities: a } } });
	assert.deepEqual(onImage(can(next, ["save", "memory", "close-errors"]), can(old, ["save"]), "test").systems.test!.abilities, ["save", "close-errors"]);
	assert.deepEqual(onImage(can(next, ["save"]), can(old, ["save", "memory", "close-errors"]), "test").systems.test!.abilities, ["save"]);
});

test("the same image with another description: the machine keeps what it was made with, and gets the kernel and its packs", async () => {
	const { release: old } = await release(), { release: next } = await release({ kernel: "kernel 2", pack: "pack 2" }, (s) => {
		s.disks = ["base", "changes", "other"] as never;
		s.agent = { path: "/new", version: 9, limits: {} };
	});
	const got = onImage(next, old, "test"), s = got.systems.test!, o = old.systems.test!, n = next.systems.test!;
	assert.deepEqual([s.kernel, s.packs, s.disks, s.agent], [n.kernel, n.packs, o.disks, o.agent]);
	assert.equal(onImage(next, got, "test"), got);
});

test("a release for another processor never goes under a machine", async () => {
	const { release: old } = await release(), { release: next } = await release({ kernel: "k" }, (s) => { s.guest = { cpu: "x86_64", page: 4096 }; });
	assert.equal(onImage(next, old, "test"), old);
	assert.equal(onImage(next, old, "no such system"), old);
});

test("a damaged or a newer release is refused with a code", async () => {
	const { release: r } = await release();
	assert.throws(() => parseRelease(JSON.stringify({ ...r, format: 2 })), { code: "protocol" });
	assert.throws(() => parseRelease(JSON.stringify({ ...r, system: "none" })), { code: "content-damaged" });
	const parts = Object.fromEntries(Object.entries(r.parts).slice(1));
	assert.throws(() => parseRelease(JSON.stringify({ ...r, parts })), { code: "content-damaged" });
});

test("a release gives the image length in whole, representable bytes", async () => {
	const { release: r } = await release(), d = r.systems.test!.image;
	for (const bytes of [0, 1.5, Number.MAX_SAFE_INTEGER + 1, "1024"]) {
		const text = JSON.stringify({ ...r, parts: { ...r.parts, [d]: { ...r.parts[d], bytes } } });
		assert.throws(() => parseRelease(text), { code: "content-damaged" });
	}
});

test("a name in a release is never a path", async () => {
	const { release: r } = await release(), d = r.systems.test!.runtime, p = r.parts[d]!;
	for (const f of ["../x.js", "a/b.js", "..%2fx.js", "", "%2e%2e", "x.js?y", "x\\y", "//evil/x.js", 7]) assert.throws(() => parseRelease(JSON.stringify({ ...r, parts: { ...r.parts, [d]: { ...p, files: [f] } } })), { code: "content-damaged" }, String(f));
	const desktop = { part: d, module: "../../p/x/app.js", memoryMiB: 1 };
	assert.throws(() => parseRelease(JSON.stringify({ ...r, systems: { test: { ...r.systems.test, desktop } } })), { code: "content-damaged" });
	parseRelease(JSON.stringify({ ...r, systems: { test: { ...r.systems.test, desktop: { ...desktop, module: p.files[0] } } } }));
});

const L = (n: number): Digest => String(n).repeat(64);
/** The same release with layers 1 to 4 and the selections desktop, desktop+office and code. */
function withLayers(r: Release, layers = [[1, 2], [1, 3, 4], [5, 6]].map((x) => x.map(L))): Release {
	const names = [["desktop"], ["desktop", "office"], ["code"]], selections = layers.map((l, i) => ({ features: names[i]!, layers: l, golden: null }));
	const parts = Object.fromEntries(layers.flat().map((d) => [d, { role: "layer" as const, need: "offline" as const, bytes: 10, files: ["1024k-0000"], tree: d.replace(/./, "a") }]));
	return { ...r, systems: { test: { ...r.systems.test!, selections } }, parts: { ...r.parts, ...parts } };
}

test("a machine gets the layers of one selection, and nothing of the others", async () => {
	const site = withLayers((await release({ golden: "golden 1" })).release), p = site.systems.test!;
	parseRelease(JSON.stringify(site));
	assert.equal(selectionFor(p, []), null);
	assert.equal(selectionFor(p, ["office"]), null, "a part of a selection has no layers");
	assert.deepEqual(selectionFor(p, ["python", "office", "desktop"])!.features, ["desktop", "office"]);
	const f = (packages: string[]) => ({ group: "daily" as const, needs: [], packages, layer: null, packs: [], bytes: 0, space: 0, seconds: 0 }), only = (id: string) => selectionFor({ ...p, features: { desktop: f(["a"]), code: f(["a"]), [id]: f([]) } }, ["desktop", "code"])!.features;
	assert.deepEqual([only("desktop"), only("code")], [["desktop"], ["code"]], "what no package manager can install must be in the layers");
	const one = withSelection(site, "test", selectionFor(p, ["desktop"])), s = one.systems.test!;
	parseRelease(JSON.stringify(one));
	assert.deepEqual([s.layers, s.layered, s.selections, s.golden], [[L(1), L(2)], ["desktop"], undefined, null], "the golden machine of the plain image has other disks");
	assert.deepEqual(Object.keys(one.parts).sort(), partsOf(s).sort());
	assert.deepEqual(layeredIn(s, ["desktop", "office"]), { layers: [L(1), L(2)], features: ["desktop"] }, "a machine keeps what it has");
	assert.notEqual(abiOf(s), abiOf(p));
	assert.throws(() => withSelection(site, "test", { features: ["desktop"], layers: [L(1)], golden: null }), { code: "content-missing" });
	const plain = withSelection(site, "test", null).systems.test!;
	assert.deepEqual([plain.layers, plain.golden, abiOf(plain)], [undefined, p.golden, p.restoreAbi]);
});

test("a machine without the desktop loads nothing of it, also with the next release", async () => {
	const site = withLayers((await release()).release), p = site.systems.test!, d = p.runtime;
	const f = (packages: string[]) => ({ group: "daily" as const, needs: [], packages, layer: null, packs: [], bytes: 0, space: 0, seconds: 0 });
	const screen = { part: L(9), module: "a", worker: "b", memoryMiB: 1 }, parts = { ...site.parts, [L(9)]: { ...site.parts[d]!, role: "desktop" as const, files: ["a"] } };
	const next: Release = { ...site, parts, systems: { test: { ...p, desktop: screen, features: { desktop: f([]), office: f([]), code: f(["gcc"]) } } } }, all = next.systems.test!;
	for (const [selection, has] of [[null, false], [all.selections![2]!, false], [all.selections![1]!, true]] as const) {
		const one = withSelection(next, "test", selection);
		parseRelease(JSON.stringify(one));
		assert.deepEqual([!!one.systems.test!.desktop, Object.hasOwn(one.parts, L(9))], [has, has]);
		const later = onImage({ ...next, systems: { test: { ...all, kernel: d } } }, one, "test");
		assert.deepEqual([later.systems.test!.kernel, !!later.systems.test!.desktop], [d, has], "the next release");
	}
	// A package manager can bring the desktop later: then the screen is there from the start.
	assert.ok(withSelection({ ...next, systems: { test: { ...all, features: { desktop: f(["icewm"]) } } } }, "test", null).systems.test!.desktop);
});

test("the layers under a machine never change: also when the same image has others now", async () => {
	const site = withLayers((await release()).release), old = withSelection(site, "test", site.systems.test!.selections![0]!), o = old.systems.test!;
	const desktop = (r: Release, d: Digest): Release => ({ ...r, systems: { test: { ...r.systems.test!, desktop: { part: d, module: "a", worker: "b", memoryMiB: 1 } } } });
	const fresh = (await release({ kernel: "kernel 2", pack: "pack 2", golden: "golden 2" })).release;
	// The site has the same selection, another one for the same features, and none.
	for (const [now, same] of [[withLayers(fresh), true], [withLayers(fresh, [[7, 8].map(L)]), false], [fresh, false]] as const) {
		const next = desktop(now, now.systems.test!.packs[0]!), got = onImage(next, old, "test"), s = got.systems.test!;
		assert.deepEqual([s.layers, s.layered, s.image, s.golden, s.selections], [o.layers, ["desktop"], o.image, null, undefined]);
		assert.equal(s.kernel, next.systems.test!.kernel);
		assert.deepEqual([s.packs, !!s.desktop], same ? [next.systems.test!.packs, true] : [o.packs, false], "what is made for one set of disks");
		for (const d of o.layers!) assert.ok(got.parts[d], "the layer stays a part");
		assert.equal(onImage(next, got, "test"), got);
	}
});

test("a list of layers that is not one is refused", async () => {
	const site = withLayers((await release()).release), p = site.systems.test!;
	for (const layers of [[L(9)], [L(1), L(1)], [p.kernel]]) {
		assert.throws(() => parseRelease(JSON.stringify({ ...site, systems: { test: { ...p, selections: [{ features: ["x"], layers, golden: null }] } } })), { code: "content-damaged" });
		assert.throws(() => parseRelease(JSON.stringify({ ...site, systems: { test: { ...p, layers } } })), { code: "content-damaged" });
	}
});

test("an updated base with the same layers preserves the existing writable disk base", async () => {
	const before = withLayers((await release({ image: "old base" })).release);
	const old = withSelection(before, "test", before.systems.test!.selections![0]!);
	const after = withLayers((await release({ kernel: "new kernel", image: "new base" })).release);
	const updated = onImage(after, old, "test"), system = updated.systems.test!;
	assert.equal(system.kernel, after.systems.test!.kernel);
	assert.equal(system.image, before.systems.test!.image);
	assert.deepEqual(system.layers, [L(1), L(2)]);
	for (const d of system.layers!) assert.deepEqual(updated.parts[d], old.parts[d]);
});
