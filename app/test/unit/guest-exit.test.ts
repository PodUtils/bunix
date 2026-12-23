// SPDX-License-Identifier: 0BSD
// The program of the guest writes its answer and can still fail after it: a good answer needs a good end.
import assert from "node:assert/strict";
import { test } from "node:test";
import { GuestOps } from "../../src/guest-ops.ts";
import type { GuestAgent } from "../../src/release.ts";

const agent: GuestAgent = { path: "/agent", version: 2, limits: { ready: 5, checkpoint: 5, suspend: 5, resume: 5, identity: 5, template: 5, stop: 5, serve: 0 } };
const ops = (answer: object, exitCode: number) => new GuestOps(agent, async () => ({ stdout: `a line of a program\n${JSON.stringify(answer)}\n`, stderr: "broken pipe", exitCode }) as never);
const good = (op: string) => ({ op, ok: true, ms: 1, faults: [] });

test("a good answer of a program that then fails is no good answer", async () => {
	await assert.rejects(ops(good("template"), 1).template(), (e: { code?: string; detail?: string }) => e.code === "guest-silent" && /exit 1/.test(e.detail ?? ""));
	await assert.rejects(ops(good("ready"), 139).ready());
	await assert.rejects(ops(good("suspend"), 124).suspend());
});

test("a good end stays good, and a fault keeps its reasons with each exit code", async () => {
	assert.equal((await ops(good("ready"), 0).ready()).ok, true);
	for (const code of [0, 1, 2]) {
		const a = await ops({ op: "ready", ok: false, ms: 1, faults: [{ step: "units", why: "one failed" }] }, code).ready();
		assert.equal(a.ok, false);
		assert.equal(a.faults.length, 1);
	}
});
