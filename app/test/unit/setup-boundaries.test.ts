// SPDX-License-Identifier: 0BSD
// @ts-nocheck: the reviewer wrote these tests in plain JavaScript, with objects that have only what a test needs.
// The edges of a setup, from an outside review: what a cut, a late write, a
// refusal and a strange name must not do.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { setImmediate as nextTurn } from "node:timers/promises";
import { test } from "node:test";

import { Estimate } from "../../src/setup/estimate.ts";
import { SetupOps } from "../../src/setup/guest.ts";
import { fit, PLAIN } from "../../src/setup/recipe.ts";
import { Runner } from "../../src/setup/run.ts";
import { newSetup } from "../../src/setup/state.ts";
import { SetupWork } from "../../src/setup/work.ts";

const digest = "1".repeat(64);
const recipe = {
  format: 1, system: "linux", features: [],
  settings: { ...PLAIN, title: "Kitchen" },
};
const system = {
  kernel: digest, image: digest, runtime: digest, packs: [], features: {},
  agent: { path: "/agent", limits: { settings: 1 } },
};
const release = {
  system: "linux", systems: { linux: system },
  parts: { [digest]: { bytes: 100 } },
};

function run(record, overrides = {}, options = {}) {
  const noop = () => {};
  const stop = options.stop ?? new AbortController();
  return new Runner({
    record, stop: stop.signal,
    estimate: new Estimate(release, record.recipe, null, 1, () => 0),
    pause: async () => stop.signal.throwIfAborted(),
    work: {
      load: async on => on(100, 100), start: noop, settings: noop,
      install: async () => [], check: noop, try: noop, save: noop,
      reopen: async () => true, keep: noop, ...overrides,
    },
    view: {
      state: noop, bytes: noop, feature: noop, total: options.total ?? noop,
      waits: noop, log: noop, ask: async fault => {
        throw new Error(`Unexpected prompt: ${fault.code}`);
      },
    },
  }).run();
}

test("A. The progress module parses", async () => {
  const path = new URL("../../src/setup/progress.ts", import.meta.url);
  const source = await readFile(path, "utf8");
  assert.doesNotThrow(() => stripTypeScriptTypes(source));
});

test("B. A delayed byte checkpoint cannot become the final record", async () => {
  let unblock;
  const gate = new Promise(resolve => { unblock = resolve; });
  let durable;
  const pending = run({ ...newSetup(recipe), state: "loading" }, {
    keep: async snapshot => {
      const copy = structuredClone(snapshot);
      if (copy.state === "loading" && copy.loaded.done > 0) await gate;
      durable = copy;
    },
  });
  await nextTurn();
  unblock();
  await pending;
  await nextTurn();
  assert.equal(durable.state, "ready");
});

test("C. Cutting the host checkpoint reissues a completed guest operation", async () => {
  for (const operation of ["settings", "install"]) {
    const withFeature = { ...recipe, features: ["editor"] };
    let durable = {
      ...newSetup(withFeature),
      state: operation === "settings" ? "settings" : "features",
    };
    let dispatches = 0;
    const stop = new AbortController();
    const guest = {
      settings: async () => {
        if (operation === "settings") dispatches++;
      },
      install: async () => {
        if (operation === "install") dispatches++;
        return ["editor=1"];
      },
    };
    await assert.rejects(run(durable, {
      ...guest,
      keep: async snapshot => {
        if (dispatches) {
          stop.abort(new Error("cut before close"));
          throw stop.signal.reason;
        }
        durable = structuredClone(snapshot);
      },
    }, { stop }), /cut before close/);
    await run(durable, guest);
    assert.equal(dispatches, 2, operation);
  }
});

test("D. A refused host name cannot complete settings", async () => {
  const machine = new EventTarget();
  machine.ask = async (_method, order) => {
    const line = JSON.stringify({
      op: "settings", ok: false, ms: 1,
      faults: [{ step: "hostname", code: "refused" }],
    });
    machine.dispatchEvent(new CustomEvent("note", {
      detail: { t: "line", id: order.id, fd: 1, line },
    }));
    return { code: 1, silent: false };
  };
  const work = new SetupWork({
    release, record: { system: "linux", setup: newSetup(recipe) },
    line() {},
  });
  work.session = { machine };
  await assert.rejects(work.settings());
});

test("D2. A refusal while Linux also waits for its image stays a refusal, and a silence is one of the line", async () => {
  for (const [silent, code] of [[false, "guest-refused"], [true, "content-offline"]]) {
    const session = new EventTarget(), machine = Object.assign(new EventTarget(), { use() {} });
    machine.ask = async (_method, order) => {
      if (!silent) machine.dispatchEvent(new CustomEvent("note", { detail: { t: "line", id: order.id, fd: 1, line: JSON.stringify({ op: "settings", ok: false, ms: 1, faults: [{ step: "zone", code: "exit", exit: 2 }] }) } }));
      return { code: silent ? null : 1, silent };
    };
    Object.assign(session, { machine, state: "running", record: { system: "linux", setup: newSetup(recipe) }, start: async () => session.dispatchEvent(new CustomEvent("proven")), end: async () => {} });
    const work = new SetupWork({ release, record: session.record, begin: () => session, line() {}, rest() {}, waits() {} });
    await work.start(new AbortController().signal);
    session.dispatchEvent(new CustomEvent("stats", { detail: { image: { stuckMs: 9000, chunks: 1, total: 2 } } }));
    await assert.rejects(work.settings(), (e) => e.code === code && (silent || e.steps[0] === "zone"));
  }
});

test("setup opens the finished Linux as one in use, before it waits for its answer: else the first writes wait for a user who is not there", async () => {
  for (const step of ["reopen", "start"]) {
    const session = new EventTarget(), did = [];
    // As the real one: Linux answers only after its first writes, and they wait until somebody uses it.
    const machine = Object.assign(new EventTarget(), { use() { did.push("use"); session.dispatchEvent(new CustomEvent("proven")); } });
    Object.assign(session, {
      state: "starting", how: "resumed", record: { system: "linux", setup: newSetup(recipe) }, end: async () => {},
      async start() { did.push("start"); this.machine = machine; this.state = "running"; },
    });
    const work = new SetupWork({ release, record: session.record, begin: () => session, line() {}, rest() {}, waits() {} });
    const late = Promise.withResolvers(), timer = setTimeout(() => late.reject(new Error(`${step}: setup waits for a user`)), 1000);
    try {
      await Promise.race([step === "reopen" ? work.reopen() : work.start(new AbortController().signal), late.promise]);
    } finally { clearTimeout(timer); await work.end(); }
    assert.deepEqual(did, ["start", "use"]);
  }
});

test("E. Completion reaches 100 percent without a rate sample", async () => {
  const totals = [];
  await run(newSetup(recipe), {}, { total: part => totals.push(part) });
  assert.equal(totals.at(-1), 1);
});

test("F. Only own entries belong to a release", () => {
  const features = Object.create({ retired: { needs: [] } });
  const systems = Object.assign(Object.create({ legacy: system }), {
    linux: { ...system, features },
  });
  const catalogue = { ...release, systems };
  assert.deepEqual(fit({ ...recipe, features: ["retired"] }, catalogue).features, []);
  assert.equal(fit({ ...recipe, system: "legacy" }, catalogue).system, "linux");
});

test("an image without manual exports without asking the guest", async () => {
	const ops = new SetupOps(system.agent, () => assert.fail("unexpected guest operation"));
	assert.equal(await ops.manual(), null);
});

test("manual reads the complete JSON line, including a large package list", async () => {
	const packages = Array.from({ length: 1400 }, (_, i) => `program-${i}`);
	const orders = [];
	const ops = new SetupOps({ path: "/agent", limits: { manual: 30 } }, () => ({
		async exec(order) {
			orders.push(order);
			return { exitCode: 0, stdout: JSON.stringify({ ok: true, packages }) + "\n", stderr: "" };
		},
	}));
	assert.deepEqual(await ops.manual(), packages);
	assert.equal(orders.length, 1);
	assert.equal(orders[0].file, "/agent");
	assert.deepEqual(orders[0].args, ["--limit", "30", "manual"]);
});

test("a bad manual answer cannot quietly become an empty or partial export", async () => {
	for (const [exitCode, stdout] of [
		[1, '{"ok":true,"packages":[]}'], [0, '{"ok":false}'], [0, '{"ok":true}'],
		[0, '{"ok":true,"packages":["git",12]}'], [0, '{"ok":true,"packages":["-y"]}'],
	]) {
		const ops = new SetupOps({ path: "/agent", limits: { manual: 10 } }, () => ({
			async exec() { return { exitCode, stdout, stderr: "" }; },
		}));
		await assert.rejects(ops.manual());
	}
});

test("custom package and shell work have no time estimate until their last checkpoint", () => {
	const r = newSetup({ ...recipe, packages: ["make"], commands: ["date"] });
	const e = new Estimate(release, r.recipe, 1e6, 1);
	assert.equal(e.left(r, 0), null);
	assert.equal(e.left({ ...r, state: "commands", nextPackage: 1 }, 0), null);
	assert.equal(typeof e.left({ ...r, state: "saving", nextPackage: 1, nextCommand: 1 }, 0), "number");
});
