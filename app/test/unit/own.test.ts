// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { test } from "node:test";
import { farOf, resultOf, volumes } from "../../src/import-run.ts";
import { parseRelease } from "../../src/release.ts";
import { helperOf, imageName, ownRelease } from "../../src/setup/own.ts";
import { release } from "./fakes.ts";

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const stream = (all: Uint8Array, cut: number) => new ReadableStream<Uint8Array>({ start(c) {
	for (let at = 0; at < all.length; at += cut) c.enqueue(all.subarray(at, at + cut));
	c.close();
} });
async function read(all: Uint8Array, cut = 1000) {
	const got: { bytes: number; data: Buffer[]; ended: boolean }[] = [];
	const list = await volumes(stream(all, cut), async (n, bytes) => {
		const v = got[n] = { bytes, data: [] as Buffer[], ended: false as boolean };
		return { write: (b) => void v.data.push(Buffer.from(b)), end: () => { v.ended = true; } };
	});
	return { list, got };
}

test("the volumes come out of the stream as they went in, wherever it is cut", async () => {
	const parts = [randomBytes(4096), randomBytes(10), randomBytes(70_001)], all = Buffer.concat(parts.flatMap((p) => [Buffer.from(`${p.length}\n`), p]));
	for (const cut of [1, 2, 7, 4096, 4101, 1e6]) {
		const { list, got } = await read(all, cut);
		assert.deepEqual(list, parts.map((p) => ({ bytes: p.length, sha256: sha(p) })), `cut ${cut}`);
		for (const [i, v] of got.entries()) assert.ok(v.ended && Buffer.concat(v.data).equals(parts[i]!));
	}
	assert.deepEqual((await read(new Uint8Array())).list, []);
});

test("an output that is cut, or that is none, is refused", async () => {
	for (const s of ["5\nabc", "5", "05\nabcde", "\n", "-1\n", "abc\n", "99999999999999999\n", "3\nabcx"]) await assert.rejects(read(Buffer.from(s), 2), { code: "content-damaged" }, JSON.stringify(s));
});

test("only a whole result counts", () => {
	const good = { ok: true, id: "fedora", version: "43", title: "Fedora Linux 43", arch: "arm64", layers: [{ bytes: 1, sha256: "a" }] };
	assert.equal(resultOf(JSON.stringify(good))!.ok, true);
	assert.deepEqual(resultOf('{"ok":false,"code":"archive","detail":"no"}'), { ok: false, code: "archive", detail: "no" });
	for (const bad of ["", "text", "{}", "null", JSON.stringify({ ...good, id: "../x" }), JSON.stringify({ ...good, version: "4 3" }), JSON.stringify({ ...good, layers: [] })]) assert.equal(resultOf(bad), null, bad);
});

test("names of images as people write them", () => {
	const same = { fedora: "docker.io/library/fedora:latest", "alpine:3": "docker.io/library/alpine:3", "me/tool": "docker.io/me/tool:latest", "quay.io/fedora/fedora:43": "quay.io/fedora/fedora:43", " ghcr.io/a/b ": "ghcr.io/a/b:latest", "localhost:5000/x": "localhost:5000/x:latest" };
	for (const [from, to] of Object.entries(same)) assert.equal(imageName(from), to);
	for (const bad of ["", "https://x.org/a", "Fedora", "a b", "-x", "a:", "--help", "a/../b"]) assert.equal(imageName(bad), null, bad);
});

test("the maker says how far it is, and other lines stay lines", () => {
	assert.deepEqual([farOf("@ unpack 45"), farOf("@ pack"), farOf("Read layer 1 of 1."), farOf("@ x 100")], [{ what: "unpack", percent: 45 }, { what: "pack", percent: null }, null, null]);
});

test("the machine of an own Linux has its own base, the kernel of the site, and nothing of the site's programs", async () => {
	const { release: r } = await release(), d = (n: number) => String(n).repeat(64), v = (n: number) => ({ digest: d(n), bytes: 5000, chunks: "AAAA", tree: d(n) });
	const s = r.systems.test!;
	s.agent = { ...s.agent, limits: { ready: 60, suspend: 60, settings: 60, install: 60, import: 600 } };
	s.features = { x: { group: "code", needs: [], packages: ["x"], layer: null, packs: [], bytes: 1, space: 1, seconds: 1 } };
	assert.equal(helperOf(r), "test");
	// Another system can have the maker too. Nobody has tested it there, so it is not taken.
	const without = { ...s, agent: { ...s.agent, limits: { ready: 60 } } };
	assert.equal(helperOf({ ...r, systems: { other: s, test: without } }), null);
	const own = ownRelease([v(1), v(2), v(3)], { id: "fedora", version: "43", title: "Fedora Linux 43" }, "test", r), o = own.systems.test!;
	parseRelease(JSON.stringify(own));
	assert.deepEqual([o.image, o.layers, o.title, o.version, o.family, o.features, o.golden], [d(1), [d(2), d(3)], "Fedora Linux 43", "43", "fedora", undefined, null]);
	assert.deepEqual(Object.keys(o.agent.limits), ["ready", "suspend"]);
	assert.equal(o.kernel, s.kernel);
	assert.equal(helperOf(own), null);
});
