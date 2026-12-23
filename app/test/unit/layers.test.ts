// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { baseOf, baseText, imageOf, imageText, sameBase } from "../../src/machines.ts";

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

import { layeredIn, selectionFor, withSelection } from "../../systems/layers.ts";
import { costOf, partsFor } from "../../src/setup/catalog.ts";
import { release } from "./fakes.ts";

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
	assert.equal(cost(ids).work - cost([]).work, 2);
	assert.equal(withSelection(site, "test", null), site);
});
