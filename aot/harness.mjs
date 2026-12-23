// SPDX-License-Identifier: 0BSD
// Start a static ELF in the kwemu test harness. For node and for a worker.

/**
 * o: { createJitHost, PackHost, harness: Module, elf: Uint8Array, name, args: [string],
 *      packs: [Module], mode: jit | eager | interp, mem32, chain,
 *      flags, record, write(fd, text), now() in ns }
 * Returns { run(), jit, pack }: run() gives the exit status.
 */
export function prepare(o) {
  const dec = new TextDecoder();
  let mem;
  const mode = o.record && !o.packs.length ? "interp" : o.mode;
  const jit = o.createJitHost({ available: mode !== "interp", eager: mode === "eager", mem32: o.mem32, chain: o.chain });
  const pack = new o.PackHost({ packs: o.packs, record: o.record, memory: () => mem, memory64: () => !o.mem32, log: o.log });
  const imports = pack.imports();
  if (o.flags & 16) {
    // Lockstep creates the test CPU first. The reference has its own counters.
    const init = imports.kw_host_pack_init;
    let initialized = false;
    imports.kw_host_pack_init = (desc) => {
      if (initialized) return 0;
      initialized = true;
      return init(desc);
    };
  }
  const inst = new WebAssembly.Instance(o.harness, {
    env: {
      host_write: (fd, p, n) => o.write(fd, dec.decode(new Uint8Array(mem.buffer, Number(p), Number(n)).slice())),
      host_now_ns: o.now,
    },
    unkernel: { ...jit.imports, ...imports },
  });
  const ex = inst.exports;
  mem = ex.memory;
  jit.attach(ex);
  pack.attach(ex);
  const args = new TextEncoder().encode([o.name, ...o.args].join("\0") + "\0");
  const size = o.elf.length, ptr = Number(ex.kwh_buf(BigInt(size + args.length)));
  new Uint8Array(mem.buffer, ptr, size).set(o.elf);
  new Uint8Array(mem.buffer, ptr + size, args.length).set(args);
  return { run: () => ex.kwh_run(BigInt(size), BigInt(args.length), o.flags), jit, pack };
}
