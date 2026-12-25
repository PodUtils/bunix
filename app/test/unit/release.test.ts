// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { onImage, parseRelease, type Ability, type Release } from "../../src/release.ts";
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
