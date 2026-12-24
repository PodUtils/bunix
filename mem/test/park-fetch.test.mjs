// SPDX-License-Identifier: 0BSD
import "./sdk.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
const { Vm } = await import("../src/vm.ts");

test("background reads use a parked guest's idle time and yield after thaw", async t => {
  const first = Promise.withResolvers(), wake = Promise.withResolvers();
  const ranges = [], pauses = [];
  let received = 0;
  const store = {
    chunks: 16, complete: false, writes: true,
    ready: c => c < received,
  };
  const image = {
    store, lastMiss: -Infinity, busy: false, closed: false,
    recheck: async () => false,
    retry() { wake.resolve(); },
    close() { this.closed = true; this.retry(); },
    pause(ms, signal) {
      pauses.push(ms);
      if (!ms || signal?.aborted) return Promise.resolve();
      if (!signal) return wake.promise;
      return Promise.race([wake.promise, new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }))]);
    },
    async fetchRange(start, end) {
      ranges.push([start, end]);
      await first.promise;
      received = end;
    },
  };
  const kernel = { kernel: {}, snapshot: async ({ hold }) => { await hold(); }, exec: async () => ({ exitCode: 0, stdout: "1 S init\n" }) };
  const vm = new Vm({}, kernel, {}, () => {}, { image, snap: { close() {} }, more: [] });
  t.after(() => { vm.close(); first.resolve(); });
  await vm.freeze(undefined, { park: true, noJobs: true });
  vm.fetchRest();
  await nextTurn();
  assert.deepEqual(ranges, [[0, 8]]);
  vm.thaw();
  first.resolve();
  await nextTurn();
  assert.equal(received, 8);
  assert.deepEqual(ranges, [[0, 8]]);
  assert.equal(pauses.at(-1), 250);
});
