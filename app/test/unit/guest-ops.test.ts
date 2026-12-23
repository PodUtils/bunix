// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { GuestOps, type Ran } from "../../src/guest-ops.ts";
import { AGENT } from "./fakes.ts";

const answer = (op: string, more: object = {}) => ({ stdout: `some text\n${JSON.stringify({ op, ok: true, ms: 1, faults: [], ...more })}\n`, stderr: "", exitCode: 0 });

test("each operation is the program of the guest with its limit, and the page waits longer", async () => {
	const ran: [string, string[], number][] = [], ops = new GuestOps(AGENT, async (file, args, ms) => (ran.push([file, args, ms]), answer(args.at(-1)!)));
	await ops.checkpoint();
	await ops.suspend();
	await ops.resume(true);
	await ops.resume(false);
	await ops.identity("52:54:00:00:00:01");
	await ops.stop();
	assert.deepEqual(ran.map(([f, a]) => [f, ...a].join(" ")), [
		"/guest --limit 10 checkpoint", "/guest --limit 10 suspend", "/guest --limit 10 --same-network resume", "/guest --limit 10 resume",
		"/guest --limit 10 --mac 52:54:00:00:00:01 identity", "/guest --limit 10 stop",
	]);
	assert.ok(ran.every(([, , ms]) => ms > 10_000 + 30_000));
});

test("a fault, no answer and the answer to something else are three failures", async () => {
	const with_ = (r: Ran) => new GuestOps(AGENT, async () => r);
	await assert.rejects(with_(answer("suspend", { ok: false, faults: [{ step: "sleep/backup", code: "exit", exit: 3 }] })).suspend(), { code: "guest-refused", detail: "suspend: sleep/backup exit 3" });
	for (const r of [{ stdout: "", stderr: "not found", exitCode: 127 }, { stdout: "{}", stderr: "", exitCode: 0 }, { stdout: "", stderr: "", exitCode: null }, answer("resume")]) await assert.rejects(with_(r).suspend(), { code: "guest-silent" });
	// `ready` with a failed service is an answer: the machine runs.
	assert.equal((await with_(answer("ready", { ok: false, state: "degraded" })).ready()).state, "degraded");
});

test("a system without an operation goes on without it, but never without an identity", async () => {
	const ops = new GuestOps({ ...AGENT, limits: { stop: 1 } }, async () => { throw new Error("nothing may run"); });
	await ops.checkpoint();
	await ops.resume(false);
	await assert.rejects(ops.identity("x"), { code: "guest-refused" });
});
