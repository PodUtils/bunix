// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { Content } from "../../src/content.ts";
import { parseRelease, type Digest } from "../../src/release.ts";
import { releaseFor, releaseWith } from "../../src/releases.ts";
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
	const f = (await releaseFor({ image: imageOf(old) }, now.release, content([old, now], listed(now, old))))!, s = f.release.systems[f.system]!;
	assert.deepEqual([s.image, s.cmdline, s.kernel, s.runtime], [imageOf(old), "old image", now.release.systems.test!.kernel, now.release.systems.test!.runtime]);
	assert.equal((await releaseFor({ image: imageOf(now) }, now.release, content([now], undefined)))!.release, now.release);
});

test("what the site does not publish is not found, whatever the list looks like", async () => {
	const old = await release({ image: "image 1" }), now = await release({ image: "image 2" }), image = imageOf(old);
	for (const list of [
		undefined, null, [], {}, "x", listed(now), { ...listed(now, old), releases: [now.name] }, { ...listed(now, old), images: { [image]: "../../x" } }, { ...listed(now, old), images: { [image]: now.name } },
	]) assert.equal(await releaseFor({ image }, now.release, content([old, now], list)), null, JSON.stringify(list));
	// The list names a release whose bytes are others.
	const c = content([now], { ...listed(now), releases: ["e".repeat(64)], images: { [image]: "e".repeat(64) } });
	await assert.rejects(releaseFor({ image }, now.release, c), { code: "content-missing" });
});

test("a release for another version of the page is not used", async () => {
	const now = await release({}, (s) => { s.protocol++; });
	assert.equal(await releaseFor({ image: imageOf(now) }, now.release, content([now], listed(now))), null);
});

test("an image that comes in a file gets all else from the site", async () => {
	const now = await release({ golden: "golden 1" }), d = "d".repeat(64), own = { digest: d, bytes: 3_000_000, chunks: "AAAA", tree: "e".repeat(64) }, n = now.release.systems.test!;
	const { release: r, system } = releaseWith(own, { system: "test" }, now.release), s = r.systems[system]!;
	parseRelease(JSON.stringify(r));
	assert.deepEqual([s.image, s.golden, s.packs, s.kernel, s.runtime, s.cmdline, s.agent], [d, null, [], n.kernel, n.runtime, n.cmdline, n.agent]);
	assert.deepEqual(Object.keys(r.parts).sort(), [d, n.kernel, n.runtime].sort());
	assert.deepEqual([r.parts[d]!.role, r.parts[d]!.files.length, r.parts[d]!.tree], ["image", 3, own.tree]);
	for (const system of ["other", "constructor", "__proto__", "toString"]) assert.throws(() => releaseWith(own, { system }, now.release), { code: "content-missing" });
});
