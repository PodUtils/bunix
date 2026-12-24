// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import test from "node:test";
import { stoppedTasks } from "../src/agent.ts";

test("a helper answer, including an empty list, needs no guest command", async () => {
  for (const reply of [[], ["sh[17]"]]) {
    let calls = 0;
    const kernel = { exec: async () => { calls++; } };
    assert.deepEqual(await stoppedTasks({ stopped: async () => reply }, kernel), reply);
    assert.equal(calls, 0);
  }
});

test("a missing or failed helper uses the stopped and traced guest threads", async () => {
  const kernel = { exec: async () => ({ exitCode: 0, stdout: "  5 S init\n 17 T sh\n 31 t a job\n" }) };
  for (const agent of [null, { stopped: async () => { throw Error("helper ended"); } }]) {
    assert.deepEqual(await stoppedTasks(agent, kernel), ["sh[17]", "a job[31]"]);
  }
});

test("a late helper uses the same fallback", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const agent = { stopped: () => new Promise(() => {}) };
  const kernel = { exec: async () => ({ exitCode: 0, stdout: "10 T sh\n" }) };
  const reply = stoppedTasks(agent, kernel);
  t.mock.timers.tick(1000);
  assert.deepEqual(await reply, ["sh[10]"]);
});

test("an already cancelled save asks neither the helper nor ps", async () => {
  const reason = new Error("cancelled");
  let calls = 0;
  const unexpected = async () => { calls++; return []; };
  await assert.rejects(stoppedTasks({ stopped: unexpected }, { exec: unexpected }, AbortSignal.abort(reason)), err => err === reason);
  assert.equal(calls, 0);
});

test("cancellation interrupts a silent helper before the fallback", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const stop = new AbortController();
  let calls = 0;
  const pending = stoppedTasks({ stopped: () => new Promise(() => {}) }, { exec: async () => { calls++; } }, stop.signal);
  stop.abort(new Error("cancelled"));
  await assert.rejects(Promise.race([pending, new Promise(resolve => setImmediate(resolve))]), err => err === stop.signal.reason);
  assert.equal(calls, 0);
});

test("cancellation in ps reaches the caller", async () => {
  const stop = new AbortController();
  const kernel = { exec: async (_path, _args, { signal }) => {
    stop.abort(new Error("cancelled"));
    signal.throwIfAborted();
  } };
  await assert.rejects(stoppedTasks(null, kernel, stop.signal), err => err === stop.signal.reason);
});

test("a failed thread check cannot authorize a save", async () => {
  for (const exec of [async () => { throw Error("timed out"); }, async () => ({ exitCode: 1 })]) {
    await assert.rejects(stoppedTasks(null, { exec }), { code: "guest-silent" });
  }
});

test("a late helper can finish while ps waits", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const helper = Promise.withResolvers();
  const started = Promise.withResolvers();
  let fallback;
  const kernel = { exec: async (_path, _args, { signal }) => {
    fallback = signal;
    started.resolve();
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  } };
  const result = stoppedTasks({ stopped: () => helper.promise }, kernel);
  t.mock.timers.tick(1000);
  await started.promise;
  helper.resolve(["sh[17]"]);
  assert.deepEqual(await result, ["sh[17]"]);
  assert.ok(fallback.aborted);
});
