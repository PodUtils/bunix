// SPDX-License-Identifier: 0BSD
// Host side of packs: the kw_host_pack_* imports of kwemu, one table for all
// packs, and the index. It uses only what a browser has too.
const ABI = 1;
const NONE = 0xffffffffffffffffn;

/**
 * packs: [{ module: WebAssembly.Module, index }]. attach() must run before the
 * first kw_cpu_init. Without packs, kwemu gets "none" and runs as before.
 */
export function createPackHost(packs) {
  const pages = new Map(), entries = new Map();
  const stats = { pages: 0, hits: 0, lookups: 0 };
  let table, enter, exp;
  for (const { index } of packs) {
    if (index.abi !== ABI) throw new Error(`pack ABI ${index.abi}, expected ${ABI}`);
    for (const [h0, h1, id, no] of index.pages) pages.set(`${h0}-${h1}`, BigInt(id) | BigInt(no) << 32n);
    for (const [key, fn, e] of index.entries) entries.set(key, BigInt(fn) | BigInt(e) << 32n);
  }
  const kernelTable = () => exp.__indirect_function_table;
  const index = (n) => (typeof kernelTable().length === "bigint" ? BigInt(n) : n);
  const imports = {
    kw_host_pack_init(desc) {
      if (!packs.length) return 0;
      const d = new Uint32Array(exp.memory.buffer, Number(desc), 6);
      if (d[0] !== ABI) return 0;
      const [, slot, ...helpers] = d;
      if (!table) {
        table = new WebAssembly.Table({ element: "anyfunc", initial: Math.max(...packs.map((p) => p.index.table)) });
        for (const { module } of packs) {
          const inst = new WebAssembly.Instance(module, { env: { memory: exp.memory, __indirect_function_table: table } });
          enter ??= inst.exports.enter;
        }
      }
      helpers.forEach((h, i) => table.set(i + 1, kernelTable().get(index(h))));
      kernelTable().set(index(slot), enter);
      return 1;
    },
    kw_host_pack_page(h0, h1) {
      stats.pages++;
      const r = pages.get(`${BigInt.asUintN(64, h0).toString(16)}-${BigInt.asUintN(64, h1).toString(16)}`);
      if (r !== undefined) stats.hits++;
      return r ?? NONE;
    },
    kw_host_pack_entry(id, off) {
      stats.lookups++;
      return entries.get(id * 4096 + off) ?? NONE;
    },
  };
  return { imports, stats, attach: (exports) => { exp = exports; } };
}
