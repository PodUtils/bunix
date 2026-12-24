// SPDX-License-Identifier: 0BSD
// Linux starts without a layer that is not whole: which programs are gone
// then, how often it is tried, and that the clean-up takes what nobody has.

import assert from "node:assert/strict";
import { test } from "node:test";
import { CodedError } from "../../../mem/src/codes.ts";
import type { Machine } from "../../../mem/src/machine.ts";
import { names, usual } from "../../src/machines.ts";
import type { Digest, Release, System } from "../../src/release.ts";
import { leftOut, openWithout } from "../../src/without.ts";

const L = (n: number): Digest => String(n).repeat(64), f = (...needs: string[]) => ({ needs });
/** desktop 1, browser 2, office 3, code 4, and 5 with the list of all packages. */
const system = { layers: [1, 2, 3, 4, 5].map(L), layered: ["desktop", "browser", "office", "code"], features: { desktop: f(), browser: f("desktop"), office: f("desktop"), code: f() } } as unknown as System;
const of: Record<number, string[]> = { 1: ["desktop"], 2: ["browser"], 3: ["office"], 4: ["code"] };
const release = { parts: Object.fromEntries([...[1, 2, 3, 4, 5].map((n) => [L(n), { role: "layer", tree: L(n).replace(/./, "a"), ...(of[n] ? { of: of[n] } : {}) }]), [L(6), { role: "image" }]]) } as unknown as Release;

test("a program goes with what needs it, and nothing else goes", () => {
	assert.deepEqual(leftOut(release, system, [L(3)]), { layers: [L(3)], features: ["office"] });
	assert.deepEqual(leftOut(release, system, [L(1)]), { layers: [L(1), L(2), L(3)], features: ["desktop", "browser", "office"] });
	assert.deepEqual(leftOut(release, system, [L(1), L(4)]), { layers: system.layers, features: system.layered }, "the last layer alone is of no use");
	assert.deepEqual(leftOut(release, system, [L(5)]), { layers: system.layers, features: system.layered }, "without the list of the packages none is whole");
	const old = { parts: { ...release.parts, [L(3)]: { ...release.parts[L(3)]!, of: undefined } } } as unknown as Release;
	assert.equal(leftOut(old, system, [L(3)]).layers.length, 5, "a release that does not say whose layer it is");
});

test("each start tries the layers again, and goes on with those that are whole", async () => {
	const tries: string[] = [], said: string[][] = [], ran: string[] = [], n = (d: Digest) => d[0]!;
	const log = (l: string) => void said.push([l]), machine = { ready: Promise.resolve(), exec: async ({ args }: { args: string[] }) => (ran.push(args[1]!), { exitCode: 0 }) } as unknown as Machine;
	const open = (missing: Digest[]) => async (without: Digest[]) => {
		tries.push(without.map(n).join(""));
		const lost = missing.filter((d) => !without.includes(d));
		// One after the other, as a line that breaks later.
		if (lost.length) throw new CodedError("layer-missing", lost[0]!);
		return machine;
	};
	assert.equal(await openWithout(release, system, open([]), (x) => said.push(x), log), machine);
	assert.deepEqual([tries.splice(0), said, ran], [[""], [], []], "a whole machine has nothing of this");
	await openWithout(release, system, open([L(3), L(2)]), (x) => said.push(x), log);
	await new Promise((r) => setTimeout(r));
	assert.deepEqual([tries.splice(0), said.splice(0)], [["", "3", "23"], [["office"], ["browser", "office"]]]);
	assert.match(ran.join(), /upperdir=\$u\/home/, "the homes of the user are there");
	await assert.rejects(openWithout(release, system, async () => { throw new CodedError("disk-in-use", "x"); }, () => {}, log), { code: "disk-in-use" });
	await assert.rejects(openWithout(release, system, async () => { throw new CodedError("layer-missing", L(5)); }, () => {}, log), { code: "layer-missing" }, "it ends");
});

test("the clean-up keeps a layer only for a machine that has it", () => {
	assert.deepEqual(usual(release), [L(6)]);
	assert.equal(names(release).length, 11);
});
