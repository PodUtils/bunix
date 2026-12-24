// SPDX-License-Identifier: 0BSD
// Linux starts without a layer that is not whole: which programs are gone
// then, how often it is tried, and that the clean-up takes what nobody has.

import assert from "node:assert/strict";
import { test } from "node:test";
import { CodedError } from "../../../mem/src/codes.ts";
import type { Machine } from "../../../mem/src/machine.ts";
import { names, usual } from "../../src/machines.ts";
import type { Digest, Release, System } from "../../src/release.ts";
import { text } from "../../src/setup/words.ts";
import { goneWith, openWithout } from "../../src/without.ts";

const L = (n: number): Digest => String(n).repeat(64), f = (...needs: string[]) => ({ needs });
/** desktop 1, browser 2, office 3, code 4, and 5 with the list of all packages. */
const system = { layers: [1, 2, 3, 4, 5].map(L), layered: ["desktop", "browser", "office", "code"], features: { desktop: f(), browser: f("desktop"), office: f("desktop"), code: f() } } as unknown as System;
const of: Record<number, string[]> = { 1: ["desktop"], 2: ["browser"], 3: ["office"], 4: ["code"] };
const release = { parts: Object.fromEntries([...[1, 2, 3, 4, 5].map((n) => [L(n), { role: "layer", tree: L(n).replace(/./, "a"), ...(of[n] ? { of: of[n] } : {}) }]), [L(6), { role: "image" }]]) } as unknown as Release;

test("a program goes with what needs it, and nothing else goes", () => {
	assert.deepEqual(goneWith(release, system, [L(3)]), ["office"]);
	assert.deepEqual(goneWith(release, system, [L(1)]), ["desktop", "browser", "office"]);
	assert.deepEqual(goneWith(release, system, [L(5)]), system.layered, "without the list of the packages none is whole");
	const old = { parts: { ...release.parts, [L(3)]: { ...release.parts[L(3)]!, of: undefined } } } as unknown as Release;
	assert.deepEqual(goneWith(old, system, [L(3)]), system.layered, "a release that does not say whose layer it is");
});

test("a start without a layer has none of them, and only when the user says so", async () => {
	const did: string[] = [], n = (d: Digest) => d[0]!;
	let homes = 0;
	const machine = { ready: Promise.resolve(), close: () => void did.push("close"), exec: async ({ args }: { args: string[] }) => (assert.match(args[1]!, /upperdir=\$u\/home/), did.push("homes"), { exitCode: homes, stderr: "no" }) } as unknown as Machine;
	const open = (missing: Digest[]) => async (without: Digest[]) => {
		did.push(`open ${without.map(n).join("")}`);
		// One after the other, as a line that breaks later.
		const lost = missing.filter((d) => !without.includes(d))[0];
		if (lost) throw new CodedError("layer-missing", lost);
		return machine;
	};
	const go = (missing: Digest[], answers?: boolean[]) => openWithout(release, system, open(missing), answers && (async (ids, all) => (did.push(`ask ${ids} of ${all.length}`), answers.shift()!)), () => {});
	assert.deepEqual([await go([], []), did.splice(0)], [{ m: machine, without: [] }, ["open "]], "a whole machine has nothing of this");
	const two = await go([L(3), L(2)], [false, true]);
	assert.deepEqual(two.without, system.layered);
	assert.deepEqual(did.splice(0), ["open ", "ask office of 4", "open ", "ask office of 4", "open 12345", "homes"], "all layers, or none");
	assert.deepEqual((await go([L(5)], [true])).without, system.layered);
	assert.deepEqual(did.splice(0), ["open ", "ask desktop,browser,office,code of 4", "open 12345", "homes"], "the last layer belongs to all programs");
	// A saved copy from another site: nobody knows what its layers are, and the page must not take the start for a whole one.
	const nameless = { ...system, layered: [] } as unknown as System, asked: string[][] = [];
	const plain = await openWithout({ parts: {} } as unknown as Release, nameless, open([L(3)]), async (...x) => (asked.push(...x), true), () => {});
	assert.deepEqual([plain.without, asked, did.splice(0)], [["layers"], [["layers"], ["layers"]], ["open ", "open 12345", "homes"]]);
	assert.match(text.incomplete.now(plain.without), /^Started without the programs of this copy\. Only your home folder is saved/);
	await assert.rejects(go([L(3)]), { code: "layer-missing" }, "nobody is there to ask");
	assert.deepEqual(did.splice(0), ["open "]);
	homes = 1;
	await assert.rejects(go([L(3)], [true]), { code: "guest-refused" }, "the home of the user is not there");
	assert.deepEqual(did.splice(0).at(-1), "close");
	await assert.rejects(openWithout(release, system, async () => { throw new CodedError("disk-in-use", "x"); }, async () => true, () => {}), { code: "disk-in-use" });
	await assert.rejects(openWithout(release, system, async () => { throw new CodedError("layer-missing", L(5)); }, async () => true, () => {}), { code: "layer-missing" }, "it ends");
});

test("the clean-up keeps a layer only for a machine that has it", () => {
	assert.deepEqual(usual(release), [L(6)]);
	assert.equal(names(release).length, 11);
});
