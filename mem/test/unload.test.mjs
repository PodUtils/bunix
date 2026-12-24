// SPDX-License-Identifier: 0BSD
// The worker keeps its word to a page that ends.
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const fakeModule = "data:text/javascript," + encodeURIComponent(`
  export class ResumeError extends Error {}
  export const b64 = () => "";
  export const Vm = { start: async () => globalThis.testVm };
`);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "./vm.ts" && context.parentURL?.endsWith("/serve-vm.ts")) {
      return { url: fakeModule, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
const { serveVm } = await import("../src/serve-vm.ts");
const { PROTOCOL } = await import("../src/protocol.ts");
hooks.deregister();

test("ordinary thaw cannot invalidate a successful unload acknowledgement", async () => {
  globalThis.testVm = {
    frozen: true,
    use() {},
    report: {},
    kernel: { exited: new Promise(() => {}) },
    startAgent: async () => {},
    prove: async () => {},
    thaw() { this.frozen = false; },
  };
  globalThis.postMessage = () => {};
  serveVm();
  const send = data => globalThis.onmessage({ data });
  const tick = () => new Promise(resolve => setImmediate(resolve));
  try {
    send({ t: "boot", protocol: PROTOCOL, cfg: {}, port: null });
    await tick();
    const done = new Int32Array(new SharedArrayBuffer(4));
    send({ t: "save-now", done, page: { text: "", seen: 0 } });
    await tick();
    assert.equal(Atomics.load(done, 0), 1);
    send({ t: "call", id: 1, op: "thaw" });
    await tick();
    assert.equal(globalThis.testVm.frozen, true);
  } finally {
    delete globalThis.testVm;
    delete globalThis.postMessage;
    delete globalThis.onmessage;
  }
});
