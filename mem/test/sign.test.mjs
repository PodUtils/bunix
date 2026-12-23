// SPDX-License-Identifier: 0BSD
// The second head of the first save, from an outside review.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { Codec, PAGE } from "../src/codec.ts";
import { SavePlan } from "../src/plan.ts";
import { FILES, SnapFile } from "../src/snapfile.ts";
import { readSlot, SLOT } from "../src/snaphead.ts";
import { codecWasm, MemDir } from "./util.ts";

const wasm = codecWasm();
const codec = () => new Codec(wasm);
const open = (d, c = codec()) => SnapFile.open(d, c);
const page = () => new Uint8Array(PAGE).fill(1);

function gated() {
  const d = new MemDir();
  const gate = Promise.withResolvers();
  d.syncNames = () => gate.promise;
  return { d, gate };
}

async function contents(s) {
  const out = new Uint8Array(PAGE);
  await s.load(out, 0);
  return out;
}

test("failed name barrier", async () => {
  const d = new MemDir();
  d.syncNames = async () => { throw new Error("name sync failed"); };
  const s = await open(d);
  try {
    assert.equal((await s.save(page(), undefined, "A")).named, false);
    await assert.rejects(s.prove(s.current));
    assert.deepEqual(await contents(s), page());
  } finally {
    s.close();
  }
});

test("proof flushes a named head inherited after a failed flush", async () => {
	const d = new MemDir();
	const original = d.open.bind(d);
	let fail = false;
	d.open = async (...args) => {
		const f = await original(...args);
		const write = f.write.bind(f), flush = f.flush.bind(f);
		let head = false;
		f.write = (buf, opts) => {
			head = opts.at < 2 * SLOT;
			return write(buf, opts);
		};
		f.flush = () => {
			if (head && fail) throw new Error("head flush failed");
			flush();
		};
		return f;
	};
	let s = await open(d);
	try {
		await s.save(page(), undefined, "A");
		await s.prove(s.current);
		fail = true;
		await assert.rejects(s.save(page(), undefined, "B"), /head flush failed/);
		fail = false;
		s.close();
		s = await open(d);
		assert.equal(s.meta(), "B");
		await s.prove(s.current);
		s.close();
		// Power fails. All writes since the last flush disappear.
		d.rand = () => 0;
		d.crash();
		s = await open(d);
		assert.equal(s.meta(), "B", "proof acknowledged a head held only in cache");
		assert.deepEqual(await contents(s), page());
	} finally {
		s.close();
	}
});

test("missing name barrier", async () => {
  const d = new MemDir();
  d.syncNames = undefined;
  const s = await open(d);
  try {
    assert.equal((await s.save(page(), undefined, "A")).named, false);
    await assert.rejects(s.prove(s.current));
  } finally {
    s.close();
  }
});

test("quick delta keeps fallback", async () => {
  const { d, gate } = gated();
  const c = codec();
  const s = await open(d, c);
  const a = page();
  const b = a.slice();
  b[0] = 9;
  try {
    await s.save(a, undefined, "A");
    const compress = c.compress.bind(c);
    c.compress = n => {
      c.raw[5] ^= 1;
      return compress(n);
    };
    await s.save(b, undefined, "B", { quick: true });
    c.compress = compress;
    const id = s.current;
    gate.resolve();
    await turn();
    await s.prove(id).catch(() => {});
    await s.reject(id);
    assert.equal(s.meta(), "A");
    assert.deepEqual(await contents(s), a);
  } finally {
    s.close();
  }
});

test("head-only damage leaves the same logical save recoverable", async () => {
  const { d, gate } = gated();
  const s = await open(d);
  try {
    await s.save(page(), undefined, "A");
    const id = s.current;
    gate.resolve();
    await s.prove(id);
    // The first save used slot zero. Its signature used slot one.
    d.bytes(FILES[0])[SLOT + 4000] ^= 1;
    await s.prove(id).catch(() => {});
  } finally {
    s.close();
  }
  const reopened = await open(d);
  try {
    assert.equal(reopened.meta(), "A");
    assert.deepEqual(await contents(reopened), page());
  } finally {
    reopened.close();
  }
});

test("shared name retry", async () => {
  const d = new MemDir();
  const initial = Promise.withResolvers();
  const retry = Promise.withResolvers();
  let calls = 0;
  d.syncNames = () => ++calls === 1 ? initial.promise : retry.promise;
  const s = await open(d);
  try {
    await s.save(page(), undefined, "A");
    await s.save(page(), undefined, "B", { quick: true });
    initial.reject(new Error("temporary"));
    await turn();
    assert.equal(calls, 2);
  } finally {
    retry.resolve();
    await turn();
    s.close();
  }
});

test("cut during signing after a failed flush and rescan", async () => {
  const { d, gate } = gated();
  const realOpen = d.open.bind(d);
  let stage = "normal";
  let stable;
  let cut;

  d.open = async (...args) => {
    const f = await realOpen(...args);
    if (args[0] !== FILES[0]) return f;
    const write = f.write.bind(f);
    const flush = f.flush.bind(f);
    let lastAt = Infinity;
    f.write = (buf, opts) => {
      lastAt = opts.at;
      if (stage === "fail clear") throw new Error("wipe failed");
      const count = write(buf, opts);
      if (stage === "sign" && lastAt < 2 * SLOT && !cut) {
        const cache = d.bytes(FILES[0]);
        cut = stable.slice();
        for (const offset of [0, SLOT]) {
          cut.set(cache.subarray(offset, offset + 512), offset);
        }
      }
      return count;
    };
    f.flush = () => {
      if (stage === "fail head" && lastAt < 2 * SLOT) {
        throw new Error("head flush failed");
      }
      flush();
      stable = d.bytes(FILES[0]).slice();
    };
    return f;
  };

  const s = await open(d);
  try {
    for (let i = 0; i < 12; i++) {
      await s.save(page(), undefined, i, { quick: true });
    }
    stage = "fail head";
    await assert.rejects(s.save(page(), undefined, 12, { quick: true }),
      /head flush failed/);
    stage = "fail clear";
    await assert.rejects(s.clear(), /wipe failed/);
    assert.equal(s.meta(), 12, "rescan selected the cache-only head");
    stage = "sign";
    gate.resolve();
    await turn();
  } finally {
    s.close();
  }

  // A repair may defer the signature. In that case cut at the last flush.
  stage = "normal";
  d.bytes(FILES[0]).set(cut ?? stable);
  const reopened = await open(d);
  try {
    assert.ok([11, 12].includes(reopened.meta()));
    assert.deepEqual(await contents(reopened), page());
  } finally {
    reopened.close();
  }
});

test("planner admits startup-shaped quiet inputs", () => {
  for (const [jobs, expected] of [[[], "park"], [null, "keep"]]) {
    const plan = new SavePlan();
    const stats = {
      jobs, sessions: 0, quietSince: 1000, fresh: false,
      peakUsed: 0, needed: 0,
    };
    assert.equal(plan.next({
      now: 1500, hiddenSince: 0, typedAt: 0, stats,
    }), expected);
  }
});

for (const mode of ["checked", "quick", "drive full"]) {
  test(`a third save can load after an unchecked delta: ${mode}`, async () => {
    const d = new MemDir(), c = codec(), a = new Uint8Array(64 * PAGE);
    // Keep the first part large enough to allow another delta.
    for (let i = 0; i < a.length; i++) a[i] = (i / PAGE + i % 251) & 255;
    let s = await open(d, c);
    try {
      await s.save(a, undefined, "A");
      const b = a.slice();
      b[0]++;
      const compress = c.compress.bind(c);
      c.compress = n => { c.raw[5] ^= 1; return compress(n); };
      await s.save(b, undefined, "B", { quick: true });
      c.compress = compress;
      b[PAGE]++;
      if (mode === "drive full") {
        d.full = true;
        await assert.rejects(s.save(b, undefined, "C"));
        d.full = false;
      } else await s.save(b, undefined, "C", { quick: mode === "quick" });
      s.close();
      s = await open(d);
      if (mode === "drive full" && s.meta() === "B") await assert.rejects(s.prove(s.current));
      assert.equal(s.meta(), mode === "drive full" ? "A" : "C");
      const out = new Uint8Array(b.length);
      await s.load(out, 0);
      assert.deepEqual(out, mode === "drive full" ? a : b);
    } finally {
      s.close();
    }
  });
}
