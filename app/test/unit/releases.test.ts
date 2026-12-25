// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { Content } from "../../src/content.ts";
import { digestOf, parseRelease, type Digest, type Release } from "../../src/release.ts";
import { Machines } from "../../src/machines.ts";
import { describe } from "../../src/image-hash.ts";
import { releaseFor, releaseWith } from "../../src/releases.ts";
import { withSelection } from "../../systems/layers.ts";
import { asRoot, MemCaches, MemDir, release, site } from "./fakes.ts";

type Made = Awaited<ReturnType<typeof release>>;
function content(all: Made[], list: unknown): Content {
	const files = new Map(all.flatMap((r) => [...r.files]));
	if (list !== undefined) files.set("releases.json", new TextEncoder().encode(JSON.stringify(list)));
	return new Content({ page: new URL("http://site/"), fetch: site(files), caches: new MemCaches(), root: asRoot(new MemDir()) });
}
const imageOf = (r: Made): Digest => r.release.systems.test!.image;
const listed = (...all: Made[]) => ({ format: 1, releases: all.map((r) => r.name), builds: [], images: Object.fromEntries(all.map((r) => [imageOf(r), r.name])) });

test("a disk gets the kernel of the site, and the facts of its image from the release that the site published", async () => {
	const old = await release({ image: "image 1" }, (s) => { s.cmdline = "old image"; }), now = await release({ image: "image 2", kernel: "kernel 2", runtime: "runtime 2" }, (s) => { s.cmdline = "new image"; });
	const f = (await releaseFor({ image: imageOf(old), system: "test" }, now.release, content([old, now], listed(now, old))))!, s = f.release.systems[f.system]!;
	assert.deepEqual([s.image, s.cmdline, s.kernel, s.runtime], [imageOf(old), "old image", now.release.systems.test!.kernel, now.release.systems.test!.runtime]);
	assert.equal((await releaseFor({ image: imageOf(now), system: "x" }, now.release, content([now], undefined)))!.release, now.release);
});

test("what the site does not publish is not found, whatever the list looks like", async () => {
	const old = await release({ image: "image 1" }), now = await release({ image: "image 2" }), image = imageOf(old);
	for (const list of [
		undefined, null, [], {}, "x", listed(now), { ...listed(now, old), releases: [now.name] }, { ...listed(now, old), images: { [image]: "../../x" } }, { ...listed(now, old), images: { [image]: now.name } }, { ...listed(now, old), releases: undefined }, { ...listed(now, old), releases: { includes: 1 } }, { ...listed(now, old), images: [image] },
	]) assert.equal(await releaseFor({ image, system: "test" }, now.release, content([old, now], list)), null, JSON.stringify(list));
	// The list names a release whose bytes are others.
	const c = content([now], { ...listed(now), releases: ["e".repeat(64)], images: { [image]: "e".repeat(64) } });
	await assert.rejects(releaseFor({ image, system: "test" }, now.release, c), { code: "content-missing" });
});

test("a small backup can use a ready local machine's image on a site that never published it", async () => {
	const first = await release({ kernel: "first kernel", runtime: "first runtime" }, s => { s.cmdline = "first command line"; });
	const now = await release({ kernel: "current kernel", runtime: "current runtime" }, s => { s.cmdline = "current command line"; });
	const current = now.release.systems.test!, data = await describe(new Blob(["local image"])), wanted = { image: data.digest, system: "test" };
	const machines = new Machines(asRoot(new MemDir())), c = content([now], listed(now));
	const find = () => releaseFor(wanted, now.release, c, machines);
	assert.equal(await find(), null, "a small backup cannot supply an unknown image");
	const whole = releaseWith(data, wanted, first.release)!;
	const record = await machines.create({ release: whole.release, system: whole.system });
	assert.equal(await find(), null, "an unfinished import cannot supply the image");
	await machines.made(record);
	const found = await find();
	assert.ok(found, "the whole import left a local image description");
	const s = found.release.systems[found.system]!, p = found.release.parts[s.image]!;
	assert.deepEqual([s.image, p.bytes, p.tree, p.chunks], [data.digest, data.bytes, data.tree, data.chunks]);
	assert.deepEqual([s.kernel, s.runtime, s.cmdline, s.agent], [current.kernel, current.runtime, current.cmdline, current.agent]);
	assert.equal(await releaseFor(wanted, now.release, c), null, "the site's release list still lacks this image");
});

test("a release for another version of the page is not used", async () => {
	const now = await release({}, (s) => { s.protocol++; });
	assert.equal(await releaseFor({ image: imageOf(now), system: "x" }, now.release, content([now], listed(now))), null);
});

test("an image that comes in a file gets all else from the site", async () => {
	const now = await release({ golden: "golden 1" }), d = "d".repeat(64), own = { digest: d, bytes: 3_000_000, chunks: "AAAA", tree: "e".repeat(64) }, n = now.release.systems.test!;
	const { release: r, system } = releaseWith(own, { system: "test" }, now.release)!, s = r.systems[system]!;
	parseRelease(JSON.stringify(r));
	assert.deepEqual([s.image, s.golden, s.packs, s.kernel, s.runtime, s.cmdline, s.agent], [d, null, [], n.kernel, n.runtime, n.cmdline, n.agent]);
	assert.deepEqual(Object.keys(r.parts).sort(), [d, n.kernel, n.runtime].sort());
	assert.deepEqual([r.parts[d]!.role, r.parts[d]!.files.length, r.parts[d]!.tree], ["image", 3, own.tree]);
	assert.throws(() => releaseWith({ ...own, digest: n.kernel }, { system: "test" }, now.release), { code: "content-damaged" });
	for (const system of ["other", "constructor", "__proto__", "toString"]) assert.throws(() => releaseWith(own, { system }, now.release), { code: "content-missing" });
});

test("of two systems with one image, the name decides; and a page without this protocol makes no machine", async () => {
	const now = await release(), t = now.release.systems.test!, two = { ...now.release, systems: { test: t, other: { ...t, cmdline: "other" } } }, c = content([now], undefined);
	assert.equal((await releaseFor({ image: t.image, system: "other" }, two, c))!.system, "other");
	assert.equal((await releaseFor({ image: t.image, system: "gone" }, two, c))!.system, "test");
	const old = await release({}, (s) => { s.protocol++; });
	assert.equal(releaseWith({ digest: "d".repeat(64), bytes: 1, chunks: "AAAA", tree: "e".repeat(64) }, { system: "test" }, old.release), null);
});

test("a saved Linux with text only gets no desktop from a site that offers one", async () => {
	const L = (n: number): Digest => String(n).repeat(64), r = (await release()).release, desktop = { part: L(5), module: "main.js", worker: "worker.js", memoryMiB: 1024 };
	const feature = { group: "desktop", needs: [], packages: [], bytes: 0, space: 0, seconds: 0, packs: [], layer: null }, t = { ...r.systems.test!, desktop, features: { desktop: feature }, selections: [{ features: ["desktop"], layers: [L(1)], golden: null }] };
	const part = { bytes: 10, files: ["x"] }, now = { ...r, systems: { test: t }, parts: { ...r.parts, [L(1)]: { ...part, role: "layer", need: "offline", files: ["1024k-0000"] }, [L(5)]: { ...part, role: "desktop", need: "prompt", files: ["main.js", "worker.js"] } } } as unknown as Release;
	// The machine is made from it, as when the user opens the file: what counts is what that one has.
	const text = new TextEncoder().encode(JSON.stringify(now)), old = { release: now, name: await digestOf(text), files: new Map([[`c/${await digestOf(text)}/release.json`, text]]) } as unknown as Made, image = imageOf(old);
	const list = { format: 1, releases: [old.name], builds: [], images: { [image]: old.name, [`${image}/${L(1)}`]: old.name } };
	const screen = async (newest: Release, layers?: Digest[]) => {
		const f = (await releaseFor({ image, system: "test", ...(layers ? { layers } : {}) }, newest, content([old], list)))!;
		return withSelection(f.release, f.system, null).systems.test!.desktop;
	};
	assert.deepEqual([await screen(now), await screen(now, [L(1)])], [null, desktop], "a file of the release of now");
	// The site has a newer kernel and image: the old release gets that kernel, and still knows what was no part of this Linux.
	const next = (await release({ kernel: "kernel 2", image: "image 2" })).release, { kernel, image: other } = next.systems.test!;
	const newer = { ...now, systems: { test: { ...t, kernel, image: other } }, parts: { ...now.parts, ...next.parts } } as unknown as Release;
	assert.deepEqual([await screen(newer), await screen(newer, [L(1)])], [null, desktop], "a file of an older release");
	const own = (n: number) => ({ digest: L(n), bytes: 3_000_000, chunks: "AAAA", tree: L(n) }), foreign = (...x: number[]) => releaseWith(own(7), { system: "test" }, now, x.map(own))!.release.systems.test!.desktop;
	assert.deepEqual([foreign(), foreign(8)], [null, desktop], "a whole copy of another site");
});

test("a disk that lies on layers gets exactly these layers, or nothing", async () => {
	const L = (n: number): Digest => String(n).repeat(64), layer = { role: "layer" as const, need: "offline" as const, bytes: 10, files: ["1024k-0000"] };
	const add = async (words: Parameters<typeof release>[0], ...sets: number[][]): Promise<Made> => {
		const r = (await release(words)).release, t = { ...r.systems.test!, selections: sets.map((s, i) => ({ features: [`f${i}`], layers: s.map(L), golden: null })) };
		const all = { ...r, systems: { test: t }, parts: { ...r.parts, ...Object.fromEntries(sets.flat().map((n) => [L(n), layer])) } }, text = new TextEncoder().encode(JSON.stringify(all)), name = await digestOf(text);
		return { release: all, name, files: new Map([[`c/${name}/release.json`, text]]) };
	};
	const old = await add({}, [1, 2], [1, 3]), now = await add({ kernel: "kernel 2" }, [1, 4]), image = imageOf(now);
	assert.equal(imageOf(old), image, "both have the same image");
	const list = { ...listed(now, old), images: { [image]: now.name, [[image, L(1), L(4)].join("/")]: now.name, [[image, L(1), L(2)].join("/")]: old.name, [[image, L(1), L(3)].join("/")]: old.name } }, c = content([old, now], list);
	const get = (layers?: Digest[]) => releaseFor({ image, system: "test", ...(layers ? { layers } : {}) }, now.release, c);
	assert.deepEqual((await get())!.release.systems.test!.layers, undefined);
	assert.deepEqual((await get([L(1), L(4)]))!.release.systems.test!.layers, [L(1), L(4)]);
	const was = (await get([L(1), L(3)]))!.release.systems.test!;
	assert.deepEqual([was.layers, was.layered, was.kernel], [[L(1), L(3)], ["f1"], now.release.systems.test!.kernel], "from the older release, with the kernel of now");
	// Never the plain image, and never the layers in another order.
	for (const no of [[L(1)], [L(3), L(1)], [L(1), L(2), L(3)], [L(9)]]) assert.equal(await get(no), null, no.map((d) => d[0]).join());
	const own = (n: number) => ({ digest: L(n), bytes: 3_000_000, chunks: "AAAA", tree: L(n) }), f = releaseWith(own(7), { system: "test" }, now.release, [own(8), own(9)])!;
	parseRelease(JSON.stringify(f.release));
	assert.deepEqual([f.release.systems.test!.layers, f.release.parts[L(8)]!.role, f.release.systems.test!.selections], [[L(8), L(9)], "layer", undefined]);
	assert.throws(() => releaseWith(own(7), { system: "test" }, now.release, [own(8), own(8)]), { code: "content-damaged" });
	// The image of now with a layer that the site has no more: what the site knows keeps its words, and no part has two roles.
	const base = { ...own(7), digest: image }, known = releaseWith(base, { system: "test" }, now.release, [own(8)])!.release;
	assert.deepEqual([known.parts[image], known.parts[L(8)]!.own, known.systems.test!.layers], [now.release.parts[image], true, [L(8)]]);
	assert.throws(() => releaseWith(base, { system: "test" }, now.release, [base]), { code: "content-damaged" });
	assert.throws(() => releaseWith(own(7), { system: "test" }, now.release, [base]), { code: "content-damaged" });
});
