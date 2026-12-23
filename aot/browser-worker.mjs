// SPDX-License-Identifier: 0BSD
// One run for browser.mjs.
import { prepare } from "./harness.mjs";
globalThis.process = { env: {}, hrtime: { bigint: () => BigInt(Math.round(performance.now() * 1e6)) } };
onmessage = async ({ data: { i, args, pack } }) => {
  const get = (u) => fetch(u, { cache: "force-cache" });
  const { createJitHost } = await import("./jit-host.mjs");
  const [harness, elf, module, index] = await Promise.all([
    WebAssembly.compileStreaming(get("/harness.wasm")),
    get(`/${i}/elf`).then((r) => r.arrayBuffer()),
    pack && WebAssembly.compileStreaming(get(`/${i}/pack.wasm`)),
    pack && get(`/${i}/pack.json`).then((r) => r.json()),
  ]);
  let out = "", err = "";
  const { run } = prepare({
    createJitHost, harness, elf: new Uint8Array(elf), name: "guest", args,
    packs: pack ? [{ module, index }] : [],
    mode: "jit", mem32: true, chain: true, flags: 1, record: false,
    write: (fd, s) => { if (fd === 2) err += s; else out += s; },
    now: () => performance.now() * 1e6,
  });
  const t = performance.now(), status = run();
  postMessage({ status, ms: performance.now() - t, out, err });
};
