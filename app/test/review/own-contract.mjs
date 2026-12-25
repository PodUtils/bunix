// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { resultOf } from "../../src/import-run.ts";
import { helperOf, imageName } from "../../src/setup/own.ts";

test("an image with both a tag and a digest uses the digest", () => {
	const pin = "@sha256:" + "a".repeat(64);
	assert.equal(imageName("registry:5000/team/linux:old" + pin), "registry:5000/team/linux" + pin);
});

test("Ubuntu can supply the helper when the default system has no maker", () => {
	const kernel = { agent: { limits: {} } }, maker = { agent: { limits: { import: 600 } } };
	const release = { system: "arch", systems: { arch: kernel, ubuntu: maker } };
	assert.equal(helperOf(release), "ubuntu");
});

test("the maker must identify a supported architecture to report success", () => {
	const result = { ok: true, id: "alpine", version: "3", title: "Alpine", layers: [{ bytes: 1, sha256: "0".repeat(64) }] };
	for (const arch of ["arm64", "aarch64"]) assert.equal(resultOf(JSON.stringify({ ...result, arch })).ok, true);
	for (const arch of ["x86_64", "i386", "", undefined]) {
		const answer = resultOf(JSON.stringify({ ...result, arch }));
		assert.equal(answer.ok, false);
		assert.equal(answer.code, "architecture");
	}
});

test("a private release takes only validated distribution fields from a backup", async () => {
	const { ownRelease } = await import("../../src/setup/own.ts");
	const { release } = await import("../unit/fakes.ts");
	const newest = (await release()).release, volume = { digest: "1".repeat(64), tree: "2".repeat(64), bytes: 1, chunks: "AAAA" };
	const info = { id: "alpine", version: "3.24", title: "Alpine <Studio> & tools" };
	const make = metadata => ownRelease([volume], metadata, newest.system, newest);
	const system = make({ ...info, agent: { limits: { install: 60 } } }).systems[newest.system];
	assert.deepEqual([system.family, system.version, system.title], [info.id, info.version, info.title]);
	assert.equal(system.agent.limits.install, undefined);
	for (const change of [{ id: "../linux" }, { version: "3 24" }, { title: "a\nb" }, { title: "a".repeat(161) }]) {
		assert.throws(() => make({ ...info, ...change }), { code: "content-damaged" });
	}
});

test("a long Linux title still has a bounded display name", () => {
	const title = "Alpine ".repeat(30);
	const result = resultOf(JSON.stringify({ ok: true, arch: "arm64", id: "alpine", version: "3", title, layers: [{}] }));
	assert.equal(result?.ok, true);
	assert.equal(result.title, title.slice(0, 160));
});
