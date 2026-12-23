// SPDX-License-Identifier: 0BSD
// @ts-nocheck: the reviewer wrote these tests in plain JavaScript, with objects that have only what a test needs.
// What a setup must do when it is stopped, cut or slow, from a second outside review.

import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as nextTurn } from "node:timers/promises";
import { Runner, stopped } from "../../src/setup/run.ts";
import { newSetup } from "../../src/setup/state.ts";
import { loadParts } from "../../src/setup/load.ts";
import { SetupWork } from "../../src/setup/work.ts";
import { runChange } from "../../src/setup/change.ts";
import { parseSetupFile } from "../../src/setup/setup-file.ts";
import { PLAIN } from "../../src/setup/recipe.ts";

function record(state, features = []) {
  return {
    ...newSetup({ format: 1, system: "debian", features, settings: {} }),
    state
  };
}

function fixture(initial, overrides = {}, viewOverrides = {}) {
  const controller = new AbortController();
  const persisted = { value: structuredClone(initial) };
  const work = {
    async load() {},
    async start() {},
    async settings() {},
    async install() { return ["tool=1"]; },
    async check() {},
    async try() {},
    async save() {},
    async reopen() { return true; },
    async keep(value) { persisted.value = structuredClone(value); },
    ...overrides
  };
  const view = {
    state() {}, bytes() {}, feature() {}, total() {}, waits() {}, log() {},
    async ask() { return "skip"; },
    ...viewOverrides
  };
  const estimate = {
    loaded() {}, begin() { return () => {}; },
    part(_record, fraction) { return fraction; },
    left() { return 1; }
  };
  const runner = new Runner({
    record: structuredClone(initial), work, view, estimate,
    stop: controller.signal, pause: async () => {}
  });
  return { runner, controller, persisted };
}

test("a successful load returning after cancellation cannot checkpoint", async () => {
  const f = fixture(record("loading"), {
    async load() { f.controller.abort(stopped()); }
  });
  await assert.rejects(f.runner.run());
  assert.equal(f.persisted.value.state, "loading");
});

test("a failed functional check preserves the installed package versions", async () => {
  const initial = record("checking", ["tool"]);
  initial.done.tool = ["tool=1"];
  const f = fixture(initial, {
    async try() { throw new Error("installed tool failed its check"); }
  });
  await f.runner.run();
  assert.deepEqual(f.runner.record.done.tool, ["tool=1"]);
  assert.deepEqual([f.runner.record.left, f.runner.record.failed], [[], ["tool"]]);
});

test("the first resumed loading paint uses retained progress", async () => {
  const initial = record("loading");
  initial.loaded = { done: 80, all: 100 };
  const paints = [];
  const f = fixture(initial, {
    async load(on) { on(80, 100); }
  }, {
    total(value) { paints.push(value); }
  });
  await f.runner.run();
  assert.equal(paints[0], 0.8);
});

test("cancellation settles a small-part load while its body is stalled", async () => {
  const stop = new AbortController();
  const entered = Promise.withResolvers();
  const body = Promise.withResolvers();
  const digest = "a".repeat(64);
  const outcome = loadParts({
    release: { parts: { [digest]: { role: "kernel", bytes: 1, files: ["kernel"] } } },
    parts: [digest],
    codec: async () => new ArrayBuffer(0),
    stop: stop.signal,
    on() {},
    content: {
      async has() { return false; },
      async keep(_part, signal) {
        entered.resolve();
        if (signal?.aborted) throw signal.reason;
        signal?.addEventListener("abort", () => body.reject(signal.reason), { once: true });
        await body.promise;
      }
    }
  }).then(() => "completed", () => "cancelled");
  await entered.promise;
  stop.abort(stopped());
  try {
    assert.equal(await Promise.race([outcome, nextTurn("still waiting")]), "cancelled");
  } finally {
    body.resolve();
    await outcome;
  }
});

test("a passing replay clears the prior failure for that program", async () => {
	const record = {
		...newSetup({ format: 1, system: "debian", features: ["tools"], settings: {} }), state: "checking",
		done: { tools: ["mc=1"] }, failed: ["tools"],
	};
	const nothing = async () => {};
	let checks = 0;
	const runner = new Runner({
		record, stop: new AbortController().signal, pause: nothing,
		work: {
			load: nothing, start: nothing, settings: nothing,
			install: async () => [], check: nothing,
			try: async () => { checks++; }, save: nothing,
			reopen: async () => true, keep: nothing,
		},
		view: {
			state() {}, bytes() {}, feature() {}, total() {}, waits() {}, log() {},
			ask: async () => { throw new Error("unexpected question"); },
		},
		estimate: {
			part: () => 0, left: () => 0,
		},
	});
	await runner.run();
	assert.equal(checks, 1);
	assert.equal(runner.record.state, "ready");
	assert.deepEqual(runner.record.failed ?? [], []);
});

test("a setup file cannot request apt's removal spelling as a package to install", () => {
	const release = { system: "debian", systems: { debian: { agent: { limits: { install: 60 } } } } };
	assert.throws(() => parseSetupFile('{"bunix":1,"packages":["editor-"]}', release, PLAIN, 8), /\$\.packages\[0\]/);
});

test("the guest disk must flush before the host records a completed command", async () => {
	const initial = record("commands");
	initial.recipe.commands = ["date"];
	const machine = new EventTarget(), events = [];
	machine.ask = async () => { events.push("command"); return { code: 0, silent: false }; };
	machine.sync = async () => { events.push("sync"); return events.filter(x => x === "sync").length > 1; };
	const session = {
		machine, record: { system: "debian", setup: initial },
		async set(next) {
			if (next.setup?.nextCommand === 1 && !this.record.setup?.nextCommand) events.push("record");
			this.record = { ...this.record, ...next };
		},
	};
	const work = new SetupWork({
		release: { systems: { debian: { agent: { limits: {} } } } },
		record: session.record, kept() {}, line() {},
	});
	work.session = session;
	const f = fixture(initial, {
		command: line => work.command(line),
		keep: next => work.keep(next),
	});
	await f.runner.run();
	assert.deepEqual(events, ["command", "sync", "sync", "record"]);
});

for (const adding of [true, false]) {
	test(`a completed program ${adding ? "addition" : "removal"} survives loss of guest memory`, async () => {
		let ram = !adding, disk = ram, flushes = 0, runs = 0;
		let host = { features: ram ? ["editor"] : [] };
		const commits = [];
		const m = { async sync() { if (++flushes === 1) return false; disk = ram; return true; } };
		await runChange({
			system: { features: { editor: { packages: ["editor"], needs: [] } } },
			record: () => host, machine: () => m, stop: new AbortController().signal, pause: async () => {},
			ops: { can: () => false, run: async () => { runs++; ram = adding; return { ok: true }; } },
			set: async x => {
				host = structuredClone({ ...host, ...x });
				commits.push([host.features.includes("editor"), disk]);
			},
			view: { step() {}, part() {}, line() {}, waits() {}, log() {}, ask: async () => { throw new Error("unexpected prompt"); } },
		}, { add: adding ? ["editor"] : [], remove: adding ? [] : ["editor"] });
		assert.deepEqual([host.features.includes("editor"), disk, host.change], [adding, adding, undefined]);
		for (const [membership, durable] of commits) assert.equal(membership, durable, "record and disk agree at each host write");
		assert.equal(runs, 1, "a flush retry does not repeat package work");
	});
}

for (const stage of ["settings", "features"]) {
	test(`the ${stage} checkpoint survives a cut immediately after its record write`, async () => {
		const initial = record(stage, stage === "features" ? ["tool"] : []);
		let ram = "before", disk = ram, atCommit, calls = 0, flushes = 0;
		const session = {
			record: { system: "debian", setup: initial },
			machine: { async sync() { if (++flushes === 1) return false; disk = ram; return true; } },
			async set(change) {
				const next = change.setup;
				if (!atCommit && next && (stage === "settings" ? next.state === "features" : Object.hasOwn(next.done, "tool"))) atCommit = disk;
				this.record = { ...this.record, ...change };
			},
		};
		const work = new SetupWork({ record: session.record, kept() {} });
		work.session = session;
		const apply = () => { ram = "applied"; calls++; };
		await fixture(initial, {
			settings: async () => apply(),
			install: async () => { apply(); return ["tool=1"]; },
			keep: next => work.keep(next),
		}).runner.run();
		assert.equal(atCommit, "applied", "disk at the first record which skips this work");
		assert.equal(calls, 1, "a flush retry does not reapply the operation");
	});
}

test("a guest failure before start settles is delivered to the setup caller", async () => {
	const session = new EventTarget();
	session.record = { system: "debian", setup: record("starting") };
	session.start = async () => {
		session.dispatchEvent(new CustomEvent("fail", { detail: { code: "guest-ended", detail: "early failure" } }));
		await nextTurn();
	};
	const work = new SetupWork({ record: session.record, begin: () => session });
	await assert.rejects(work.start(new AbortController().signal), /early failure/);
});
