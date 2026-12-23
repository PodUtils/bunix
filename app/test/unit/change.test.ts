// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Machine } from "../../../mem/src/machine.ts";
import type { MachineRecord } from "../../src/machines.ts";
import type { Feature, System } from "../../src/release.ts";
import { packagesOnlyOf, planChange, runChange, type Change } from "../../src/setup/change.ts";

const feature = (packages: string[], needs: string[] = []): Feature => ({ group: "code", needs, packages, layer: null, packs: [], bytes: 1, space: 1, seconds: 1, check: ["true"] });
const all: Record<string, Feature> = { python: feature(["python3", "git"]), code: feature(["gcc", "git"]), web: feature(["django"], ["python"]) };

test("a change removes first what needs another one, and adds what is needed first", () => {
	assert.deepEqual(planChange(all, ["python", "web"], ["code"]), { add: ["code"], remove: ["web", "python"] });
	assert.deepEqual(planChange(all, [], ["web"]), { add: ["python", "web"], remove: [] });
	assert.deepEqual(planChange(all, ["python"], ["python"]), { add: [], remove: [] });
	assert.deepEqual(packagesOnlyOf(all, "python", ["python", "code"]), ["python3"], "git stays for the other one");
});

/** A Linux that runs the operations, a drive with the record, and a user who answers "go on without". */
function world(o: { change?: Change; has?: string[]; bad?: string } = {}) {
	const did: string[] = [], writes: Partial<MachineRecord>[] = [], stop = new AbortController();
	let record = { features: o.has ?? [], ...(o.change ? { change: o.change } : {}) } as unknown as MachineRecord;
	const system = { agent: { path: "/g", version: 2, limits: { install: 10, remove: 10, try: 10 } }, features: all } as unknown as System;
	const run = (op: string, args: string[]) => {
		did.push(`${op} ${args.join(" ")}`);
		return o.bad && args.includes(o.bad) ? { ok: false } : { ok: true, packages: args };
	};
	const w = {
		did, writes, stop, get record() { return record; },
		go: (change: Change) => runChange({
			system, record: () => record, machine: () => ({}) as Machine, stop: stop.signal, pause: async () => {},
			set: async (x: Partial<MachineRecord>) => {
				writes.push(structuredClone(x));
				record = JSON.parse(JSON.stringify({ ...record, ...x })) as MachineRecord;
			},
			view: { waits() {}, log() {}, step() {}, part() {}, line() {}, ask: async () => "skip" },
			ops: { can: () => true, run: async (op: string, args: string[]) => { const a = run(op, args); if (!a.ok) throw Object.assign(new Error("no"), { code: "guest-refused" }); return a; } },
		} as unknown as Parameters<typeof runChange>[0], change),
	};
	return w;
}

test("a change installs, tests and removes, and the record says each step", async () => {
	const w = world({ has: ["python"] });
	assert.deepEqual(await w.go({ add: ["code"], remove: ["python"] }), { left: [], failed: [] });
	assert.deepEqual(w.did, ["remove python3 git", "install gcc git", "try true"]);
	assert.deepEqual([w.record.features, w.record.change], [["code"], undefined]);
});

test("what cannot be installed is left out, with all that needs it", async () => {
	const w = world({ bad: "python3" });
	assert.deepEqual(await w.go({ add: ["python", "web", "code"], remove: [] }), { left: ["python", "web"], failed: [] });
	assert.deepEqual(w.record.features, ["code"]);
});

test("a cut change goes on with what is missing", async () => {
	const change = { add: ["python", "code"], remove: [] }, w = world({ change, has: ["python"] });
	await w.go(change);
	assert.deepEqual(w.did, ["install gcc git", "try true"]);
});

test("a later visit skips a removal already recorded before the tab closed", async () => {
	const change = { remove: ["web", "python"], add: [] };
	const w = world({ has: ["python"], change });
	await w.go(change);
	assert.deepEqual(w.did, ["remove python3 git"]);
	assert.deepEqual(w.record.features, []);
	assert.equal(w.record.change, undefined);
});

test("keeping a program after a failed removal also keeps what it needs", async () => {
	const w = world({ has: ["python", "web"], bad: "django" });
	await w.go({ remove: ["web", "python"], add: [] });
	assert.ok(w.did.includes("remove django"));
	assert.ok(!w.did.includes("remove python3 git"));
	assert.deepEqual(w.record.features, ["python", "web"]);
});

test("a tab that has lost the machine cannot begin a program change", async () => {
	const w = world();
	w.stop.abort(new Error("the machine moved"));
	await assert.rejects(w.go({ add: ["code"], remove: [] }), /the machine moved/);
	assert.deepEqual(w.writes, []);
	assert.deepEqual(w.did, []);
});
