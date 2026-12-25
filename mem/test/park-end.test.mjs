// SPDX-License-Identifier: 0BSD
// The end of the page, and a machine that leaves the memory at the same time.
import "./sdk.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as nextTurn } from "node:timers/promises";
const { serveVm } = await import("../src/serve-vm.ts");
const { Vm } = await import("../src/vm.ts");
import { PROTOCOL } from "../src/protocol.ts";
import { SavePlan, SAVES } from "../src/plan.ts";

function doneWord() {
  return new Int32Array(new SharedArrayBuffer(4));
}

async function withWorker(vm, run) {
  const originalStart = Vm.start;
  const globals = ["postMessage", "onmessage"].map(
    name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]
  );
  const replies = [];
  try {
    Vm.start = async () => vm;
    globalThis.postMessage = message => replies.push(message);
    serveVm();
    const send = data => globalThis.onmessage({ data });
    send({ t: "boot", cfg: {}, port: null, protocol: PROTOCOL });
    await nextTurn();
    assert.ok(replies.some(message => message.t === "boot" && message.ok));
    await run(send, replies);
  } finally {
    Vm.start = originalStart;
    for (const [name, descriptor] of globals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
}

function guest() {
  return {
    report: {},
    kernel: { exited: new Promise(() => {}) },
    startAgent: async () => {},
    prove: async () => {},
    frozen: false,
    use() {},
    ending: false,
    thaw() { this.frozen = false; }
  };
}

for (const frozen of [false, true]) {
	for (const safe of [false, true]) {
		test(`page end waits for durable storage: frozen=${frozen}, safe=${safe}`, async () => {
			const vm = guest();
			const gate = Promise.withResolvers();
			let freezes = 0;
			vm.frozen = frozen;
			vm.freeze = async () => {
				freezes++;
				vm.frozen = true;
				return { named: false };
			};
			vm.prove = async () => {
				assert.equal(vm.frozen, true);
				if (!await gate.promise) throw new Error("name sync failed");
			};
			await withWorker(vm, async send => {
				const done = doneWord();
				send({ t: "save-now", done, page: { text: "", seen: 0 } });
				await nextTurn();
				assert.equal(freezes, frozen ? 0 : 1);
				// 3: it is in its file. Only 1 says that it is saved.
				assert.equal(Atomics.load(done, 0), frozen ? 0 : 3, "save acknowledged before the name barrier");
				gate.resolve(safe);
				await nextTurn();
				assert.equal(Atomics.load(done, 0), safe ? 1 : 2);
			});
		});
	}
}

for (const held of [false, true]) {
  test(`cancel while proof waits preserves the prior hold: ${held}`, async () => {
    const vm = guest();
    const proof = Promise.withResolvers();
    vm.frozen = held;
    vm.freeze = async () => { vm.frozen = true; };
    vm.prove = () => proof.promise;
    await withWorker(vm, async send => {
      const done = doneWord();
      send({ t: "save-now", done, page: { text: "", seen: 0 } });
      await nextTurn();
      assert.equal(vm.ending, true);
      send({ t: "go-on" });
      await nextTurn();
      assert.equal(vm.ending, false);
      assert.equal(vm.frozen, held);
      proof.resolve();
      await nextTurn();
      assert.equal(Atomics.load(done, 0), 2);
    });
  });
}

test("a rejected held save cannot satisfy a late save-now", async () => {
  const vm = guest();
  vm.frozen = true;
  vm.release = async () => { throw new Error("snapshot: damaged"); };
  await withWorker(vm, async (send, replies) => {
    send({ t: "call", id: 7, op: "release" });
    await nextTurn();
    assert.ok(replies.some(m => m.t === "reply" && m.id === 7 && m.error));
    const done = doneWord();
    send({ t: "save-now", done, page: { text: "", seen: 0 } });
    await nextTurn();
    assert.equal(Atomics.load(done, 0), 2);
  });
});

test("a newer closing save keeps its hold after the older go-on", async () => {
  const vm = guest();
  const gate = Promise.withResolvers();
  let started = false;
  vm.freeze = async () => {
    started = true;
    await gate.promise;
    vm.frozen = true;
    return {};
  };
  await withWorker(vm, async send => {
    const a = doneWord();
    const b = doneWord();
    const page = { text: "", seen: 0 };
    send({ t: "save-now", done: a, page });
    await nextTurn();
    assert.equal(started, true);
    send({ t: "go-on" });
    send({ t: "save-now", done: b, page });
    gate.resolve();
    await nextTurn();
    assert.equal(Atomics.load(b, 0), 1);
    assert.equal(vm.frozen, true);
    assert.equal(vm.ending, true);
  });
});

test("permanently unavailable jobs need the planner's null state", () => {
  function decisions(jobs) {
    const plan = new SavePlan();
    const stats = {
      jobs, sessions: 0, fresh: false, quietSince: 1,
      peakUsed: 0, needed: 0
    };
    return [2, 20, 200].map(n => plan.next({
      now: n * SAVES.keepEvery, hiddenSince: 0, typedAt: 0, stats
    }));
  }
  assert.deepEqual(decisions(undefined), [null, null, null]);
  assert.equal(decisions(null)[0], "keep");
});

test("a key while the machine leaves the memory stops that, when there is still time", async () => {
  const vm = guest();
  let needs = 0;
  vm.need = () => needs++;
  await withWorker(vm, async (send) => {
    send({ t: "need" });
    assert.equal(needs, 1);
  });
});
