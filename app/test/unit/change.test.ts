// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { CodedError } from "../../../mem/src/codes.ts";
import type { Machine } from "../../../mem/src/machine.ts";
import type { MachineRecord } from "../../src/machines.ts";
import type { Feature, System } from "../../src/release.ts";
import { packagesOnlyOf, planChange, runChange, type Change } from "../../src/setup/change.ts";
import { Refusal, type SetupAnswer, type SetupOp } from "../../src/setup/guest.ts";
import { PLAIN } from "../../src/setup/recipe.ts";

const feature = (packages: string[], needs: string[] = []): Feature => ({ group: "code", needs, packages, layer: null, packs: [], bytes: 1, space: 1, seconds: 1, check: ["true"] });
const all: Record<string, Feature> = { python: feature(["python3", "git"]), code: feature(["gcc", "git"]), web: feature(["django"], ["python"]), empty: feature([]), layer: feature([]), switch: { ...feature([]), on: ["turn", "on"], off: ["turn", "off"] } };

test("a change removes first what needs another one, and adds what is needed first", () => {
	assert.deepEqual(planChange(all, ["python", "web"], ["code"]), { add: ["code"], remove: ["web", "python"] });
	assert.deepEqual(planChange(all, [], ["web"]), { add: ["python", "web"], remove: [] });
	assert.deepEqual(planChange(all, ["python"], ["python"]), { add: [], remove: [] });
	assert.deepEqual(packagesOnlyOf(all, "python", ["python", "code"]), ["python3"], "git stays for the other one");
});

function world(o: { change?: Change; has?: string[]; bad?: string; packages?: string[]; /** The package manager says yes and does nothing. */ lies?: boolean ; half?: { name: string; removal: boolean; status?: string }[]; /** What the record says, when it differs from Linux. */ record?: string[]; removePlan?: (names: string[]) => Promise<string[]>; resumeRemoval?: (names: string[], allowed: string[]) => Promise<{ retained: string[]; stayed: string[] }> } = {}) {
	const did: string[] = [], writes: Partial<MachineRecord>[] = [], stop = new AbortController();
	const machine = { sync: async () => true }, there = new Set((o.has ?? []).flatMap((id) => all[id]!.packages));
	let record = {
		features: o.record ?? o.has ?? [], change: o.change,
		recipe: { format: 1, system: "debian", settings: PLAIN, features: [], packages: o.packages ?? [] },
	} as unknown as MachineRecord;
	const system = { agent: { path: "/g", version: 2, limits: { install: 10, remove: 10, try: 10 } }, features: all } as unknown as System;
	const w = {
		did, writes, stop, machine, get record() { return record; },
		beforeWrite: (_x: Partial<MachineRecord>) => {},
		beforeGuest: (_op: string) => {},
		refuse: "",
		answer: (_code: string, _id: string | null, _needed?: string[]): "again" | "skip" => "skip",
		go: (change: Change, desktop?: Feature) => runChange({
			desktop,
			system, record: () => record, machine: () => machine as Machine, stop: stop.signal, pause: async () => {},
			set: async (x: Partial<MachineRecord>) => {
				w.beforeWrite(x);
				writes.push(structuredClone(x));
				record = JSON.parse(JSON.stringify({ ...record, ...x })) as MachineRecord;
			},
			view: {
				waits() {}, log() {}, step() {}, part() {}, line() {},
				ask: async (f, id) => w.answer(f.code, id, f.needed),
			},
			file: async () => new Uint8Array(),
			ops: {
				removePlan: o.removePlan,
				resumeRemoval: o.resumeRemoval,
				can: () => true,
				install: async (f) => (await w.run("install", f.packages)).packages!,
				finish: async () => (did.push("finish cut"), ""),
				unfinished: async () => { w.beforeGuest("audit"); return (o.half ?? []).map((p) => ({ status: "rH", ...p })); },
				order: async (program) => void did.push(program.join(" ")),
				update: async () => void (await w.run("install", ["update"])),
				present: async (names) => names.filter((n) => there.has(n)),
				run: (op, args) => w.run(op, args),
			},
		}, change),
		run: async (op: SetupOp, args: string[]): Promise<SetupAnswer> => {
			did.push(`${op} ${args.join(" ")}`);
			w.beforeGuest(op);
			if (o.bad && args.includes(o.bad)) throw new CodedError("guest-refused", "no");
			if (op === w.refuse) throw new Refusal({ op, ok: false, ms: 1, faults: [{ step: "test", code: "exit", exit: 1 }] });
			if (!o.lies) for (const n of args) if (op === "install") there.add(n);
			else if (op === "remove") there.delete(n);
			return { op, ok: true, ms: 1, faults: [], packages: args };
		},
	};
	return w;
}

test("a change installs, tests and removes, and the record says each step", async () => {
	const w = world({ has: ["python"] });
	assert.deepEqual(await w.go({ add: ["code"], remove: ["python"] }), { left: [], failed: [] });
	assert.deepEqual(w.did.filter((x) => !x.startsWith("finish")), ["remove python3", "install gcc git", "try true"], "git stays, because what comes next needs it");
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
	assert.deepEqual(w.did.filter((x) => !x.startsWith("finish")), ["install gcc git", "try true"]);
});

test("a later visit skips a removal already recorded before the tab closed", async () => {
	const change = { remove: ["web", "python"], add: [] };
	const w = world({ has: ["python"], change });
	await w.go(change);
	assert.deepEqual(w.did.filter((x) => !x.startsWith("finish")), ["remove python3 git"]);
	assert.deepEqual(w.record.features, []);
	assert.equal(w.record.change, undefined);
});

test("keeping a program after a failed removal also keeps what it needs", async () => {
	const w = world({ has: ["python", "web"], bad: "django" });
	const result = await w.go({ remove: ["web", "python"], add: [] });
	assert.ok(w.did.includes("remove django"));
	assert.ok(!w.did.includes("remove python3 git"));
	assert.deepEqual(w.record.features, ["python", "web"]);
	assert.deepEqual(result.kept, ["web", "python"], "the result names what stayed installed");
});

test("a tab that has lost the machine cannot begin a program change", async () => {
	const w = world();
	w.stop.abort(new Error("the machine moved"));
	await assert.rejects(w.go({ add: ["code"], remove: [] }), /the machine moved/);
	assert.deepEqual(w.writes, []);
	assert.deepEqual(w.did.filter((x) => !x.startsWith("finish")), []);
});

test("handover during the guest flush leaves the plan with the next owner", async () => {
	const w = world(), plan = { add: ["code"], remove: [] };
	w.machine.sync = async () => { w.stop.abort(new Error("the machine moved")); return true; };
	await assert.rejects(w.go(plan), /the machine moved/);
	assert.deepEqual(w.did.filter((x) => !x.startsWith("finish")), ["install gcc git"]);
	assert.deepEqual(w.writes, [{ change: { ...plan, audit: ["gcc", "git"] } }]);
	assert.deepEqual(w.record.features, []);
});

test("a full drive retries the record write without repeating the guest operation", async () => {
	const w = world(), questions: unknown[] = [];
	let full = true;
	w.beforeWrite = (x) => {
		if (full && x.features?.includes("code")) throw new CodedError("disk-full", "the record did not fit");
	};
	w.answer = (code, id) => {
		questions.push([code, id]);
		full = false;
		return "again";
	};
	await w.go({ add: ["code"], remove: [] });
	assert.deepEqual(questions, [["disk-full", null]]);
	assert.deepEqual(w.did.filter((x) => !x.startsWith("finish")), ["install gcc git", "try true"]);
	assert.deepEqual([w.record.features, w.record.change], [["code"], undefined]);
});

test("a kill during a program test resumes the test with the installed program", async () => {
	const first = world();
	first.beforeGuest = (op) => {
		if (op === "try") first.stop.abort(new Error("power cut"));
	};
	await assert.rejects(first.go({ add: ["code"], remove: [] }), /power cut/);
	assert.ok(first.record.change);
	const next = world({ has: first.record.features, change: first.record.change });
	await next.go(next.record.change!);
	assert.deepEqual(next.did.filter((x) => !x.startsWith("finish")), ["try true"]);
	assert.deepEqual([next.record.features, next.record.change], [["code"], undefined]);
});

test("removing a program keeps packages chosen separately in the setup file", async () => {
	const w = world({ has: ["python"], packages: ["git"] });
	await w.go({ add: [], remove: ["python"] });
	assert.deepEqual(w.did.filter((x) => !x.startsWith("finish")), ["remove python3"]);
	assert.deepEqual(w.record.features, []);
});

test("the release dependencies determine removal order for any recorded feature order", () => {
	assert.deepEqual(planChange(all, ["web", "python"], []), { add: [], remove: ["web", "python"] });
});

test("a program that another one of the user needs stays, and the question comes at once with the names", async () => {
	const w = world({ has: ["python"] }), asked: unknown[] = [];
	w.beforeGuest = (op) => { if (op === "remove") throw new Refusal({ op: "remove", ok: false, ms: 1, faults: [{ step: "remove", code: "needed", exit: 1 }], needed: ["client"] }); };
	w.answer = (code, id, needed) => (asked.push([code, id, needed]), "skip");
	const end = await w.go({ add: [], remove: ["python"] });
	assert.deepEqual([asked, end.kept, w.did.filter((x) => !x.startsWith("finish")).length, w.record.features], [[["guest-refused", "python", ["client"]]], ["python"], 1, ["python"]]);
});

test("a program that Linux does not show afterwards is neither added nor removed", async () => {
	const lost = world({ lies: true });
	assert.deepEqual(await lost.go({ add: ["code"], remove: [] }), { left: ["code"], failed: [] });
	assert.deepEqual(lost.record.features, []);
	const stays = world({ has: ["code"], lies: true });
	assert.deepEqual(await stays.go({ add: [], remove: ["code"] }), { left: [], failed: [], kept: ["code"] });
	assert.deepEqual(stays.record.features, ["code"]);
});

test("nothing to install is not added, and nothing to remove is not removed", async () => {
	const w = world({ has: ["layer"] });
	assert.deepEqual(await w.go({ add: ["empty"], remove: ["layer"] }), { left: ["empty"], failed: [], kept: ["layer"] });
	assert.deepEqual([w.did, w.record.features], [[], ["layer"]]);
});

test("a switch counts as off only when its test fails", async () => {
	const w = world({ has: ["switch"] });
	assert.deepEqual((await w.go({ add: [], remove: ["switch"] })).kept, ["switch"]);
	assert.deepEqual(w.did.filter((x) => !x.startsWith("finish")), ["turn off", "try true"]);
	const off = world({ has: ["switch"] });
	off.refuse = "try";
	assert.deepEqual(await off.go({ add: [], remove: ["switch"] }), { left: [], failed: [] });
	assert.deepEqual(off.record.features, []);
});

test("an update of the desktop is kept in the record until it is done, and a refusal leaves the old one", async () => {
	const pack = { group: "desktop", needs: [], packages: ["bunix-desktop"], bytes: 1, space: 1, seconds: 1, layer: null, packs: [], own: { part: "", brings: [], version: "2+b", size: 1, space: 1 } };
	for (const [refuse, left] of [["", []], ["install", ["desktop"]]] as const) {
		const w = world({ has: ["python"] });
		w.refuse = refuse;
		assert.deepEqual((await w.go({ add: [], remove: [], update: true }, pack)).left, left);
		assert.equal(w.writes[0]!.change?.update, true);
		assert.equal(w.record.change, undefined);
		assert.deepEqual(w.record.features, ["python"]);
	}
});

test("a removal that was cut is finished although the program is not there any more", async () => {
	// Half removed: the page saw that it is not there. The record of the change still has it.
	const w = world({ has: ["python"], record: [], change: { add: [], remove: ["python"] } });
	await w.go({ add: [], remove: ["python"] });
	assert.deepEqual(w.did, ["finish cut", "remove python3 git"], "what a cut left first, then the removal");
	assert.deepEqual([w.record.features, w.record.change], [[], undefined]);
	const fresh = world({ has: [] });
	await fresh.go({ add: [], remove: ["python"] });
	assert.deepEqual(fresh.did, [], "without a cut, what is not there is not removed");
});

test("\"finished\" is what the package manager shows: else the change stays and says which packages", async () => {
	const half = [{ name: "git", removal: true }, { name: "mine", removal: false }];
	const w = world({ has: ["python"], half });
	assert.deepEqual(await w.go({ add: [], remove: ["python"] }), { left: [], failed: [], unfinished: ["git"] });
	assert.deepEqual(w.record.change, { add: [], remove: [], kept: [], audit: ["python3", "git"] });
	const add = world({ half: [{ name: "mine", removal: false }] });
	assert.deepEqual(await add.go({ add: ["code"], remove: [] }), { left: [], failed: [] }, "a package of the user is not this change");
	assert.equal(add.record.change, undefined);
});

test("Continue keeps the unfinished package until its state changes", async () => {
	const half = [{ name: "gcc", removal: false }];
	const w = world({ has: ["python"], half });
	const first = await w.go({ add: ["code"], remove: ["python"] });
	assert.deepEqual(first.unfinished, ["gcc"]);
	assert.ok(w.record.change);
	const next = await w.go(w.record.change);
	assert.deepEqual(next.unfinished, ["gcc"], "dpkg still reports the same unfinished package");
	assert.ok(w.record.change);
});

test("a failed final package query keeps the change for the next visit", async () => {
	const w = world();
	w.beforeGuest = (op) => {
		if (op === "audit") throw new CodedError("disk-full", "the package state is unavailable");
	};
	await w.go({ add: ["code"], remove: [] }).catch(() => {});
	assert.ok(w.record.change, "a failed query did not confirm that the change finished");
});

test("a saved removal still runs when dpkg has only a half-installed package", async () => {
	const change = { add: [], remove: ["python"] };
	const w = world({ has: [], change, half: [{ name: "python3", removal: true, status: "rH" }] });
	await w.go(change);
	assert.ok(w.did.includes("remove python3 git"));
	assert.ok(w.record.change);
});

test("each removal is first saved with the names apt plans to take", async () => {
	const w = world({ has: ["web", "python"], removePlan: async (names) => [...names, "library"] });
	await w.go({ add: [], remove: ["web", "python"] });
	for (const [id, names] of [["web", ["django", "library"]], ["python", ["python3", "git", "library"]]] as const) {
		const first = w.writes.find((x) => x.change?.remove[0] === id);
		assert.deepEqual(first?.change?.removing, names);
	}
});

test("later saved removals cannot adopt a new apt plan", async () => {
	const change = { add: [], remove: ["python", "code"], removing: ["python3"] };
	const called: string[][] = [];
	const w = world({ change, has: ["python", "code"], removePlan: async () => ["new-orphan"],
		resumeRemoval: async (_names, allowed) => { called.push(allowed); return { retained: [], stayed: [] }; } });
	await w.go(change);
	assert.deepEqual(called, [["python3"], ["gcc"]]);
});
