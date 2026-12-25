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

test("a private plan fits the guest's disk limit before it is published", async () => {
	const { ownRelease } = await import("../../src/setup/own.ts");
	const { release } = await import("../unit/fakes.ts");
	const { MAX_LAYERS } = await import("../../systems/layers.ts");
	const newest = (await release()).release;
	const parts = Array.from({ length: MAX_LAYERS + 2 }, (_, i) => ({
		digest: i.toString(16).padStart(64, "0"), bytes: 1, chunks: "AAAA", tree: "f".repeat(64),
	}));
	const make = volumes => ownRelease(volumes, { id: "debian", version: "13", title: "Debian" }, newest.system, newest);
	assert.equal(make(parts.slice(1)).systems[newest.system].layers.length, MAX_LAYERS);
	assert.throws(() => make(parts), { code: "content-damaged" });
});

test("an extra output volume is refused before its staging file opens", async () => {
	const { MAX_LAYERS } = await import("../../systems/layers.ts");
	const { volumes } = await import("../../src/import-run.ts");
	const pipe = new Blob(["1\nx".repeat(MAX_LAYERS + 2)]).stream();
	let opened = 0;
	await assert.rejects(volumes(pipe, async () => {
		opened++;
		return { write() {}, end() {} };
	}), { code: "content-damaged" });
	assert.equal(opened, MAX_LAYERS + 1);
});

test("a private machine keeps only the volumes that the person brought", async () => {
	const { ownRelease } = await import("../../src/setup/own.ts");
	const { release } = await import("../unit/fakes.ts");
	const { release: site } = await release();
	const host = site.systems[site.system], extra = "3".repeat(64);
	site.parts[extra] = { role: "layer", need: "offline", bytes: 1, files: [] };
	host.layers = [extra];
	host.layered = ["desktop"];
	const base = { digest: "1".repeat(64), tree: "2".repeat(64), bytes: 1, chunks: "AAAA" };
	const plan = ownRelease([base], { id: "debian", version: "13", title: "Debian" }, site.system, site);
	const machine = plan.systems[site.system];
	assert.deepEqual(machine.layers ?? [], []);
	assert.deepEqual(machine.layered ?? [], []);
	assert.deepEqual(Object.keys(plan.parts).sort(), [base.digest, host.kernel, host.runtime].sort());
	assert.deepEqual(host.layers, [extra]);
});
