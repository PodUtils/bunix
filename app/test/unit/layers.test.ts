// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { baseOf, baseText, imageOf, imageText, sameBase, Machines } from "../../src/machines.ts";

import { abiOf, layeredIn, selectionFor, withSelection } from "../../systems/layers.ts";
import { costOf, partsFor } from "../../src/setup/catalog.ts";
import { asRoot, MemCaches, MemDir, release } from "./fakes.ts";
import { SECONDS } from "../../src/setup/estimate.ts";
import { newSetup } from "../../src/setup/state.ts";
import { PLAIN } from "../../src/setup/recipe.ts";

const digest = (i: number) => i.toString(16).padStart(64, "0");
test("a disk identifies its base and its ordered layers", () => {
	const image = digest(0), layers = [digest(1), digest(2)], base = { image, layers };
	assert.deepEqual(baseOf(baseText(base)), base);
	assert.equal(imageOf(baseText(base)), null);
	assert.equal(baseText({ image, layers: [] }), imageText(image));
	assert.equal(baseText({ image, layers: [] }), JSON.stringify({ bunix: 1, image }));
	assert.ok(!sameBase(base, { image, layers: layers.toReversed() }));
	assert.ok(!sameBase(base, { image: digest(3), layers }));
	for (const bad of [[digest(1), digest(1)], [image], [""], "x", {}, null, Array.from({ length: 89 }, (_, i) => digest(i + 1))]) {
		assert.equal(baseOf(JSON.stringify({ bunix: 2, image, layers: bad })), null);
	}
	assert.throws(() => baseText({ image, layers: Array.from({ length: 89 }, (_, i) => digest(i + 1)) }), /14/);
	assert.deepEqual(baseOf(baseText({ image, layers: Array.from({ length: 14 }, (_, i) => digest(i + 1)) }))?.layers.length, 14);
});

test("a selection uses only the requested features and counts each download once", async () => {
	const site = (await release()).release, plain = site.systems.test!, a = digest(1), b = digest(2);
	const small = { features: ["desktop"], layers: [a], golden: null };
	const full = { features: ["desktop", "office"], layers: [a, b], golden: null };
	const feature = { group: "daily" as const, needs: [], packages: ["x"], layer: null, packs: [], bytes: 20, space: 40, seconds: 2 };
	const p = { ...plain, selections: [small, full], features: { desktop: feature, office: feature, tools: feature } };
	const part = { bytes: 100, files: ["piece"], role: "layer" as const, need: "offline" as const };
	const r = { ...site, systems: { test: p }, parts: { ...site.parts, [a]: part, [b]: part } };
	const ids = ["tools", "office", "desktop"], pick = selectionFor(p, ids);
	assert.equal(pick, full);
	assert.equal(selectionFor(p, ["tools"]), null);
	const plan = withSelection(r, "test", small);
	assert.deepEqual(layeredIn(plan.systems.test!, ids), { features: small.features, layers: small.layers });
	assert.ok(!plan.parts[b]);
	assert.ok(!Object.hasOwn(plan.systems.test!, "selections"));
	assert.equal(partsFor(p, ids).filter((d) => d === a).length, 1);
	const cost = (ids: string[]) => costOf(r, { system: "test", features: ids }, new Map([[a, 100]]));
	assert.equal(cost(ids).parts - cost([]).parts, 100);
	assert.equal(cost(ids).packages, 20);
	assert.equal(cost(ids).work - cost([]).work, 2 + SECONDS.checking, "what is chosen is checked, and only what no layer has is installed");
	assert.equal(withSelection(site, "test", null), site);
});


test("deleting a machine releases only the layers no other machine needs", async () => {
	const site = (await release()).release, plain = site.systems.test!, [common, left, right] = [digest(10), digest(11), digest(12)] as const;
	const selections = [left, right].map((d, i) => ({ features: [i ? "right" : "left"], layers: [common, d], golden: null }));
	const part = { role: "layer" as const, need: "offline" as const, bytes: 100, files: ["piece"] };
	const r = { ...site, systems: { test: { ...plain, selections } }, parts: { ...site.parts, [common]: part, [left]: part, [right]: part } };
	const m = new Machines(asRoot(new MemDir()));
	const create = (id: string) => m.create({ system: "test", release: r, setup: newSetup({ format: 1, system: "test", features: [id], settings: PLAIN }) });
	const a = await create("left"), b = await create("right");
	const wa = (await m.release(a.id))!, wb = (await m.release(b.id))!;
	assert.deepEqual(layeredIn(wa.systems.test!, []).layers, [common, left]);
	assert.notEqual(abiOf(wa.systems.test!), abiOf(wb.systems.test!));
	assert.equal(abiOf(plain), plain.restoreAbi);
	assert.ok([common, left, right].every((d) => wa.parts[d] || wb.parts[d]));
	await m.remove(a.id);
	const kept = await m.needs();
	assert.ok(!kept.has(left) && kept.has(common) && kept.has(right));
	await m.remove(b.id);
	assert.equal((await m.needs()).size, 0);
});

test("snapshot identity changes with the layer order or with a new base", async () => {
	const site = (await release()).release, plain = site.systems.test!, layers = [digest(1), digest(2)];
	const a = abiOf({ ...plain, layers });
	assert.notEqual(a, abiOf({ ...plain, layers: layers.toReversed() }));
	assert.notEqual(a, abiOf({ ...plain, image: digest(3), layers }));
	assert.equal(abiOf({ ...plain, layers: [] }), plain.restoreAbi);
});

test("a cut or wrong bytes inside the second layer leave the first layer readable", async () => {
	const { CHUNK, ChunkStore } = await import("../../../mem/src/chunkstore.ts");
	const { Codec } = await import("../../../mem/src/codec.ts");
	const { MemDir: MemoryDir, codecWasm } = await import("../../../mem/test/util.ts");
	const { describe } = await import("../../src/image-hash.ts");
	const { holdsAll, keepImage } = await import("../../src/image-store.ts");
	const disks = await Promise.all([3, 7].map(async (value) => {
		const bytes = new Uint8Array(CHUNK * 3).fill(value), blob = new Blob([bytes]);
		const part = { ...await describe(blob), role: "layer" as const, need: "offline" as const, files: ["piece"] };
		const store = await ChunkStore.open(new MemoryDir(), new Codec(codecWasm()));
		return { bytes, blob, part, store };
	}));
	const [first, second] = disks as [typeof disks[number], typeof disks[number]];
	try {
		assert.equal(await keepImage(first.blob, first.part, first.store, true), true);
		const cut = new Error("read interrupted");
		const interrupted = { size: second.blob.size, slice(a: number, b: number) {
			if (a >= CHUNK) throw cut;
			return second.blob.slice(a, b);
		} } as Blob;
		await assert.rejects(keepImage(interrupted, second.part, second.store, true), cut);
		assert.equal(holdsAll(second.store, second.part), false);
		const changed = second.bytes.slice();
		changed[CHUNK + 100]! ^= 1;
		await assert.rejects(keepImage(new Blob([changed]), second.part, second.store, true), { code: "content-damaged" });
		assert.equal(holdsAll(second.store, second.part), false);
		assert.equal(holdsAll(first.store, first.part), true);
		assert.equal(await keepImage(second.blob, second.part, second.store, true), true);
		assert.equal(holdsAll(second.store, second.part), true);
	} finally {
		for (const disk of disks) disk.store.close();
	}
});

test("incompatible layer-only choices fail before machine creation", async () => {
	const { release: r } = await release(), p = r.systems.test!;
	const feature = { group: "daily" as const, needs: [], packages: [], layer: null, packs: [], bytes: 0, space: 0, seconds: 0 };
	const make = (id: string, i: number) => ({ features: [id], layers: [digest(i)], golden: null });
	const system = { ...p, selections: [make("a", 1), make("b", 2)], features: { a: feature, b: feature } };
	const machines = new Machines(asRoot(new MemDir()));
	const setup = newSetup({ format: 1, system: "test", features: ["a", "b"], settings: PLAIN });
	await assert.rejects(machines.create({ release: { ...r, systems: { test: system } }, system: "test", setup }), { code: "content-missing" });
	assert.deepEqual(await machines.unfinished(), []);
});

test("offline size includes the active layers only", async () => {
	const { Content } = await import("../../src/content.ts");
	const { Offline } = await import("../../src/offline.ts");
	const { site } = await import("./fakes.ts");
	const { release: r, files } = await release();
	const layers = [digest(4), digest(5)], system = { ...r.systems.test!, layers };
	const part = { role: "layer" as const, need: "offline" as const, bytes: 100, files: ["piece"] };
	const releaseWithLayers = { ...r, systems: { test: system }, parts: { ...r.parts, [digest(4)]: part, [digest(5)]: part, [digest(6)]: part } };
	const content = new Content({ page: new URL("http://site/"), caches: new MemCaches(), root: asRoot(new MemDir()), fetch: site(files) });
	const offline = new Offline({ shell: async () => true, log: () => {} });
	try {
		await offline.keep(content, releaseWithLayers, system);
		const size = [system.kernel, system.runtime, system.image, ...layers].reduce((n, d) => n + releaseWithLayers.parts[d]!.bytes, 0);
		assert.equal(offline.state.all, size);
		assert.equal(offline.state.ready, false);
	} finally {
		offline.end();
	}
});

test("an interrupted plan write can recover from the published release", async () => {
	const { release: r } = await release(), d = digest(9), layer = { bytes: 9, files: ["piece"], role: "layer" as const, need: "offline" as const };
	const catalog = { ...r, systems: { test: { ...r.systems.test!, selections: [{ features: ["tools"], layers: [d], golden: null }] } }, parts: { ...r.parts, [d]: layer } };
	const root = new MemDir(), machines = new Machines(asRoot(root));
	const record = await machines.create({ system: "test", release: catalog, setup: newSetup({ format: 1, system: "test", features: ["tools"], settings: PLAIN }) });
	root.dirs.get("machines-2")!.dirs.get(record.id)!.files.delete(`release-${record.release}.json`);
	const { digestOf } = await import("../../src/release.ts");
	const published = await digestOf(new TextEncoder().encode(JSON.stringify(catalog)));
	const restored = await machines.startWith(record.id, async (d) => { assert.equal(d, published); return catalog; });
	assert.deepEqual(layeredIn(restored.release.systems.test!, []).layers, [d]);
	assert.deepEqual(await machines.release(record.id), restored.release);
});

test("setup keeps partial progress when a shared layer is still loading", async () => {
	const { loadParts } = await import("../../src/setup/load.ts");
	const { Content } = await import("../../src/content.ts");
	const { release: r } = await release(), d = digest(31);
	r.parts[d] = { role: "layer", need: "offline", bytes: 200, files: ["piece"] };
	let have = 80;
	const progress: number[] = [];
	const run = () => loadParts({
		content: new Content({ page: new URL("https://test.invalid/"), caches: new MemCaches(), root: asRoot(new MemDir()) }), release: r, parts: [d, d],
		codec: async () => new ArrayBuffer(0), stop: new AbortController().signal,
		on: (n, total) => { assert.equal(total, 200); progress.push(n); },
		makeWorker: () => {
			const w = {
				onmessage: (_: { data: object }) => {}, terminate: () => {},
				postMessage: () => queueMicrotask(() => {
					w.onmessage({ data: { t: "bytes", done: have } });
					w.onmessage({ data: { t: "done" } });
				}),
			};
			return w as unknown as Worker;
		},
	});
	await assert.rejects(run(), { code: "disk-in-use" });
	assert.equal(progress.at(-1), 80);
	have = 200;
	await run();
	assert.equal(progress.at(-1), 200);
});

test("a feature tested on the base can run without a layer or a package", async () => {
	const { featuresOf, sourceHash } = await import("../../systems.ts");
	const builtin = { group: "daily" as const, needs: [], packages: [], check: ["/bin/true"] };
	const image = digest(4), root = { sha256: image, size: 1024, id: "test" };
	const tried = { image, features: { builtin: { of: sourceHash(builtin), bytes: 0, space: 0, seconds: 1 } } };
	const pkg = { id: "test", root, tried, features: { builtin, extra: { ...builtin, check: ["/bin/extra"] } } };
	const plain = featuresOf(pkg, [], false);
	assert.deepEqual(Object.keys(plain), ["builtin"]);
	assert.equal(Object.hasOwn(plain.builtin!, "onBase"), false);
	assert.deepEqual(featuresOf({ ...pkg, tried: null }, [], false), {});
	assert.ok(featuresOf({ ...pkg, tried: null }, [], true).builtin);
	const selection = { features: ["builtin", "extra"], layers: [digest(5)], golden: null };
	const features = featuresOf(pkg, [selection], false);
	const system = { ...(await release()).release.systems.test!, features, selections: [selection] };
	const { requiredLayers } = await import("../../systems/layers.ts");
	assert.deepEqual(requiredLayers(system, ["builtin", "extra"]), ["extra"]);
});

test("a tried selection keeps every feature when its dependency is listed last", async () => {
	const { featuresOf } = await import("../../systems.ts");
	const feature = { group: "daily" as const, needs: [], packages: [], check: ["/bin/true"] };
	const features = {
		office: { ...feature, needs: ["desktop"] },
		missing: { ...feature, needs: ["absent"] },
		cycle: { ...feature, needs: ["cycle"] },
		desktop: feature,
	};
	const pkg = { id: "test", root: { sha256: digest(1), size: 1024, id: "test" }, tried: null, features };
	const selection = { features: ["desktop", "office"], layers: [digest(2)], golden: null };
	for (const trial of [false, true]) {
		const published = featuresOf(pkg, [selection], trial);
		assert.deepEqual(Object.keys(published).sort(), ["desktop", "office"]);
	}
});

test("a selection of the producer with a part that nobody can choose is refused", async () => {
	const { selectionInputs } = await import("../../systems.ts"), { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import("node:fs"), { tmpdir } = await import("node:os"), { join } = await import("node:path");
	const root = mkdtempSync(join(tmpdir(), "layers-")), image = digest(4), f = (parts?: string[]) => ({ group: "daily", needs: [], packages: [], ...(parts ? { parts } : {}) });
	const pkg = { id: "test", root: { sha256: image, size: 1, id: "test" }, features: { desktop: f(), browser: f(["firefox"]) } } as unknown as Parameters<typeof selectionInputs>[0];
	const read = (features: string[]) => {
		writeFileSync(join(root, "test", "a.json"), JSON.stringify({ schema: "podos-selection-1", system: "test", base: image, features, layers: [{ name: "desktop", sha256: digest(5) }] }));
		return selectionInputs(pkg, root).map((x) => x.selection.features);
	};
	try {
		mkdirSync(join(root, "test"));
		assert.deepEqual(read(["desktop"]), [["desktop"]]);
		assert.deepEqual(read(["desktop", "firefox"]), [["browser", "desktop"]]);
		assert.throws(() => read(["desktop", "office"]), /no feature of test has office/);
	} finally {
		rmSync(root, { recursive: true });
	}
});

test("a machine without a disk gets another plan, and one with a disk keeps its own", async () => {
	const site = (await release()).release, p = site.systems.test!, a = digest(1), b = digest(2), f = { group: "daily" as const, needs: [], packages: [], layer: null, packs: [], bytes: 0, space: 0, seconds: 0 };
	const part = { ...site.parts[p.image]!, role: "layer" as const }, source = { ...site, parts: { ...site.parts, [a]: part, [b]: part }, systems: { test: { ...p, features: { one: f, two: f }, selections: [{ features: ["one"], layers: [a], golden: null }, { features: ["one", "two"], layers: [a, b], golden: null }] } } };
	const m = new Machines(asRoot(new MemDir())), setup = newSetup({ format: 1, system: "test", features: ["one", "two"], settings: PLAIN });
	const r = await m.create({ release: source, system: "test", setup, name: "both" });
	assert.deepEqual((await m.release(r.id))!.systems.test!.layers, [a, b]);
	const next = await m.replan(r, source, ["one"], { name: "one", setup: { ...setup, left: ["two"] } });
	assert.deepEqual([(await m.release(r.id))!.systems.test!.layers, next.name, next.setup!.left, next.plan!.features], [[a], "one", ["two"], ["one"]]);
	assert.ok(!(await m.needs()).has(b), "the clean-up can take the other layer");
	// After a power cut the plan comes back from the release of the site.
	assert.deepEqual((await m.startWith(r.id, async () => source)).release.systems.test!.layers, [a]);
	await assert.rejects(m.replan({ ...next, state: "ready" }, source, [], {}), { code: "state" });
	await assert.rejects(m.replan(next, source, ["two"], {}), { code: "state" }, "no layers for this choice");
});

test("a fresh setup takes only the golden for its selected disks and sizes", async () => {
	const { setupGolden, forGolden } = await import("../../systems/golden-choice.ts");
	const { costOf: layeredCost } = await import("../../systems/golden-catalog.ts");
	const { release: site } = await release();
	const p = site.systems.test!, layer = digest(41), golden = digest(42);
	const selection = { features: ["desktop"], layers: [layer], golden };
	p.features = { desktop: { group: "daily", needs: [], packages: [], layer: null, packs: [], bytes: 0, space: 0, seconds: 0, memoryMiB: 768 } };
	p.memoryMiB = 384;
	p.selections = [selection];
	site.parts[layer] = { role: "layer", need: "offline", bytes: 40, files: ["a"] };
	site.parts[golden] = { role: "golden", need: "prompt", bytes: 60, files: ["b"], memoryMiB: 768 };
	const recipe = { system: "test", features: ["desktop"] };
	const plan = withSelection(site, "test", selection);
	for (const release of [site, plan]) {
		const copy = setupGolden(release, "test", recipe.features);
		assert.equal(copy?.part, site.parts[golden]);
		assert.equal(forGolden(release, "test", copy!.memory).systems.test!.memoryMiB, 768);
		assert.equal(release.systems.test!.memoryMiB, 384);
		assert.equal(setupGolden(release, "test", recipe.features, { memoryMiB: 512 }), null);
		assert.equal(setupGolden(release, "test", recipe.features, { diskGiB: p.diskGiB + 1 }), null);
		assert.equal(layeredCost(release, recipe).first - costOf(release, recipe).first, 60);
	}
	assert.equal(setupGolden(site, "test", []), null);
	assert.deepEqual(layeredCost(site, { ...recipe, features: [] }), costOf(site, { ...recipe, features: [] }));
});

test("a golden needs the CPU count, RAM and disk size of the machine", async () => {
	const { hardwareFits } = await import("../../systems/snapshot-layers.ts");
	const saved = { cpus: 1, memoryBytes: 768 * 2 ** 20 }, bytes = 32 * 2 ** 30;
	const machine = { cpus: 1, memoryMiB: 768, diskGiB: 32 };
	assert.ok(hardwareFits(saved, bytes, machine));
	for (const change of [{ cpus: 2 }, { memoryMiB: 384 }, { diskGiB: 64 }])
		assert.equal(hardwareFits(saved, bytes, { ...machine, ...change }), false);
});

test("a layer whose packages nobody has tried stops the build", async () => {
	const { featuresOf, sourceHash } = await import("../../systems.ts");
	const desktop = { group: "daily" as const, needs: [], packages: [], parts: ["desktop"], check: ["/bin/true"] }, browser = { ...desktop, needs: ["desktop"], packages: ["firefox"] };
	const image = digest(1), root = { sha256: image, size: 1024, id: "test" }, pkg = { id: "test", root, tried: null, features: { desktop, browser } };
	const selection = { features: ["browser", "desktop"], layers: [digest(2)], golden: null };
	assert.throws(() => featuresOf(pkg, [selection], false), /browser of test: its layer is there, but nobody has tried its packages/);
	const tried = { image, features: { browser: { of: sourceHash(browser), bytes: 7, space: 1, seconds: 1 } } };
	const good = featuresOf({ ...pkg, tried }, [selection], false);
	assert.deepEqual([good.browser!.packages, good.browser!.bytes, good.desktop!.packages], [["firefox"], 7, []]);
	assert.throws(() => featuresOf({ ...pkg, features: { desktop: { group: "daily" as const, needs: [], packages: [] } } }, [], true), /nobody would get anything/);
});
