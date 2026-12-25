// SPDX-License-Identifier: 0BSD
// Orders to a parked machine that come at the same time.
import "./sdk.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
const { Machine } = await import("../src/machine.ts");
import { SavePlan } from "../src/plan.ts";
const { serveVm } = await import("../src/serve-vm.ts");
const { Vm } = await import("../src/vm.ts");
import { PROTOCOL } from "../src/protocol.ts";

async function openPage(t, handle) {
  const machine = await Machine.open({
    base: "https://test.invalid/",
    module: new WebAssembly.Module(
      Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0)
    ),
    codec: new ArrayBuffer(0),
    kernelId: "test",
    abi: "test",
    dir: "test",
    agent: { file: "/agent", args: [] },
    boot: {},
    policy: false,
    view: { hidden: false, onChange: () => () => {} },
    makeWorker() {
      const worker = {
        terminate() {},
        send(message) {
          queueMicrotask(() => worker.onmessage({ data: message }));
        },
        reply(call, value) {
          worker.send({ t: "reply", id: call.id, value });
        },
        postMessage(message) {
          if (message.t === "boot") {
            worker.send({ t: "boot", ok: true, report: { how: "booted" } });
            worker.send({ t: "user" });
          } else {
            handle(worker, message);
          }
        },
      };
      return worker;
    },
  });
  t.after(() => machine.close());
  return machine;
}

test("a key typed after stop is delivered to the replacement guest", async (t) => {
  const stopping = Promise.withResolvers();
  const stopped = new Set();
  const delivered = [];
  const machine = await openPage(t, (worker, message) => {
    if (message.op === "freeze") worker.reply(message, {});
    if (message.op === "release") {
      stopped.add(worker);
      stopping.resolve(() => worker.reply(message));
    }
    if (message.t === "write" && !stopped.has(worker)) {
      delivered.push(new TextDecoder().decode(message.data));
    }
  });

  await machine.park();
  const release = machine.release();
  const finish = await stopping.promise;
  machine.write("K");
  finish();
  await release;
  await nextTurn();
  assert.deepEqual(delivered, ["K"]);
});

test("disposal ends a compact waiting for the close hold", async (t) => {
  const old = Object.getOwnPropertyDescriptor(globalThis, "crossOriginIsolated");
  Object.defineProperty(globalThis, "crossOriginIsolated", { value: true, configurable: true });
  t.after(() => {
    if (old) Object.defineProperty(globalThis, "crossOriginIsolated", old);
    else delete globalThis.crossOriginIsolated;
  });
  const machine = await openPage(t, (worker, message) => {
    if (message.op === "release") assert.equal(machine.saveNow(0), true);
    if (message.t === "save-now") Atomics.store(message.done, 0, 1);
    if (message.t === "call") worker.reply(message, {});
  });
  const compact = machine.compact();
  await nextTurn();
  assert.equal(machine.state, "suspended");
  machine.close();
  await assert.rejects(compact, /closed/);
  assert.equal(machine.state, "off");
});

test("a generic call cannot leave page and guest in opposite states", async (t) => {
  let frozen = false;
  const machine = await openPage(t, (worker, message) => {
    if (message.op === "freeze") frozen = true;
    if (message.op === "thaw") frozen = false;
    worker.reply(message, {});
  });

  await machine.park();
  await machine.ask("thaw").catch(() => {});
  assert.equal(machine.state === "parked" || machine.state === "frozen", frozen);
});

test("worker death during release recovery leaves the page off", async (t) => {
  const machine = await openPage(t, (worker, message) => {
    if (message.op === "freeze") worker.reply(message, {});
    if (message.op === "release") {
      worker.send({
        t: "reply", id: message.id,
        error: { code: "snapshot-damaged", detail: "readback failed" },
      });
    }
    if (message.op === "thaw") {
      queueMicrotask(() => worker.onerror({
        message: "worker ended", preventDefault() {},
      }));
    }
  });

  await machine.park();
  await assert.rejects(machine.release());
  assert.equal(machine.state, "off");
});

function serveFake(t, vm, start = async () => vm) {
  const previousPost = globalThis.postMessage;
  const previousHandler = globalThis.onmessage;
  const boot = Promise.withResolvers();
  globalThis.postMessage = (message) => {
    if (message.t === "boot") boot.resolve(message);
  };
  t.after(() => {
    if (previousPost === undefined) delete globalThis.postMessage;
    else globalThis.postMessage = previousPost;
    if (previousHandler === undefined) delete globalThis.onmessage;
    else globalThis.onmessage = previousHandler;
  });
  t.mock.method(Vm, "start", start);
  serveVm();
  const send = (data) => globalThis.onmessage({ data });
  send({ t: "boot", protocol: PROTOCOL, cfg: {}, port: null });
  return { send, boot: boot.promise };
}

test("go-on undoes the replacement save after the original freeze fails", async (t) => {
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  let attempts = 0;
  const vm = {
    frozen: false,
    use() {},
    kernel: { exited: new Promise(() => {}) },
    async startAgent() {},
    async freeze() {
      await (++attempts === 1 ? first.promise : second.promise);
      this.frozen = true;
      return {};
    },
    thaw() { this.frozen = false; },
  };
  const { send, boot } = serveFake(t, vm);
  assert.equal((await boot).ok, true);
  const done = new Int32Array(new SharedArrayBuffer(4));
  send({ t: "call", id: 1, op: "freeze" });
  send({ t: "save-now", done, page: { text: "", seen: 0 } });
  send({ t: "go-on" });
  first.reject(new Error("drive error"));
  await nextTurn();
  second.resolve();
  await nextTurn();
  assert.equal(vm.frozen, false);
  assert.notEqual(vm.ending, true);
});

test("unknown guest jobs do not authorize an indefinite stop", () => {
  const stats = {
    sessions: 0, quietSince: 1, fresh: false,
    peakUsed: 1024, needed: 1024, jobs: null,
  };
  for (const hiddenSince of [0, 1]) {
    const plan = new SavePlan();
    const step = plan.next({ now: 1_000_000, hiddenSince, typedAt: 0, stats });
    assert.ok(step !== "park" && step !== "sleep", String(step));
  }
  assert.equal(new SavePlan().next({
    now: 1_000_000, hiddenSince: 0, typedAt: 0,
    stats: { ...stats, jobs: [] },
  }), "park");
});

test("an answer that comes too late does not count for the next pause", async () => {
  const { GuestLink } = await import("../src/netlink.ts");
  const { port1, port2 } = new MessageChannel();
  const link = new GuestLink(port1, new Uint8Array(6)), asked = [];
  port2.onmessage = ({ data }) => { if (data.t === "pause") asked.push(data.id); };
  try {
    const stop = new AbortController(), first = link.pause(stop.signal);
    await new Promise((r) => setTimeout(r, 20));
    stop.abort(new Error("a key"));
    await assert.rejects(first, /a key/);
    let done = false;
    const second = link.pause().then(() => (done = true));
    await new Promise((r) => setTimeout(r, 20));
    port2.postMessage({ t: "paused", id: asked[0] });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(done, false);
    port2.postMessage({ t: "paused", id: asked[1] });
    await second;
    // A network worker that ended: the guest is not held for ever.
    await assert.rejects(link.pause(), /does not answer/);
  } finally {
    port1.close();
    port2.close();
  }
});

for (const outcome of ["saved", "cancelled", "failed"]) {
  test(`close during worker start: ${outcome}`, async t => {
    const start = Promise.withResolvers();
    const vm = {
      frozen: false, use() {}, kernel: { exited: new Promise(() => {}) },
      async startAgent() {}, async freeze() { this.frozen = true; },
      async prove() { assert.equal(this.frozen, true); },
    };
    const { send, boot } = serveFake(t, vm, () => start.promise);
    const done = new Int32Array(new SharedArrayBuffer(4));
    send({ t: "save-now", done, page: { text: "", seen: 0 } });
    if (outcome === "cancelled") send({ t: "go-on" });
    await nextTurn();
    assert.equal(Atomics.load(done, 0), 0);
    if (outcome === "failed") start.reject(new Error("boot failed"));
    else start.resolve(vm);
    assert.equal((await boot).ok, outcome !== "failed");
    await nextTurn();
    assert.equal(Atomics.load(done, 0), outcome === "saved" ? 1 : 2);
    assert.equal(vm.frozen, outcome === "saved");
  });
}

for (const late of ["frame", "key", "held frame", "held key", "none", "explicit"]) {
  test("check the final park decision after the network pause: " + late, async t => {
    const link = { frames: 3, pause: async () => {}, resume() {}, close() {} };
    const decisions = [];
    const kernel = { kernel: {}, async snapshot({ hold }) {
      if (late === "frame" || late === "explicit") link.frames++;
      if (late === "key") vm.need();
      const held = hold();
      if (late === "held frame") link.onWant();
      if (late === "held key") kernel.kernel.onHeldIrq(2);
      decisions.push(await held);
    } };
    const vm = new Vm({ savesStopped: true }, kernel, {}, () => {}, {
      snap: { close() {} }, link, more: [],
    });
    t.after(() => vm.close());
    const freeze = vm.freeze(undefined, { park: true, noJobs: true,
      idleFrames: late === "explicit" ? undefined : 3 });
    if (late.endsWith("frame") || late.endsWith("key")) {
      await assert.rejects(freeze, { code: "save-cancelled", detail: late.endsWith("frame") ? "network" : "event" });
      assert.equal(vm.frozen, false);
    } else {
      await freeze;
      assert.equal(vm.frozen, true);
      vm.thaw();
    }
    await nextTurn();
    assert.equal(decisions.length, 1);
    assert.match(decisions[0], /^continue/);
  });
}

for (const why of ["event", "network"]) {
  test("a wake before the park reply leaves the page running: " + why, async t => {
    const machine = await openPage(t, (worker, message) => {
      if (message.op !== "freeze") return;
      worker.send({ t: "woke", why });
      worker.reply(message, {});
    });
    await assert.rejects(machine.park(), { code: "save-cancelled", detail: why });
    assert.equal(machine.state, "running");
  });
}

for (const reason of ["job", "cancelled", "network"]) {
  test("a refused park keeps pending writes on an untouched return: " + reason, async t => {
    const { Hold } = await import("../../disk/src/hold.ts");
    const hold = new Hold();
    hold.begin();
    let writes = 0;
    const pending = hold.pass(512, () => { writes++; });
    const { GuestLink } = await import("../src/netlink.ts");
    const { port1, port2 } = new MessageChannel();
    const link = new GuestLink(port1, new Uint8Array(6));
    port2.onmessage = ({ data }) => {
      if (data.t === "pause") port2.postMessage({ t: "paused", id: data.id });
    };
    t.after(() => { port1.close(); port2.close(); });
    const vm = new Vm({ savesStopped: true }, { kernel: {} }, {}, () => {}, {
      snap: { close() {} }, data: { hold }, more: [], link,
    });
    t.after(() => vm.close());
    const inspected = Promise.withResolvers(), answer = Promise.withResolvers();
    vm.agent = { jobs() { inspected.resolve(); return answer.promise; }, async idle() {} };
    const cancel = new AbortController();
    const park = vm.freeze(cancel.signal, { park: true, idleFrames: link.frames });
    await inspected.promise;
    if (reason === "cancelled") cancel.abort(new Error("the page cancelled park"));
    if (reason === "network") link.send(Uint8Array.of(1));
    answer.resolve(reason === "job" ? ["build"] : []);
    const errors = { job: { code: "guest-works" }, cancelled: /the page cancelled park/,
      network: { code: "save-cancelled", detail: "network" } };
    await assert.rejects(park, errors[reason]);
    assert.equal(writes, 0, "the refused operation released the guest write");
    assert.equal(hold.waits, true);
    vm.use();
    await pending;
    assert.equal(writes, 1);
  });
}
