// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { test } from "node:test";
import { Sha256 } from "../../src/sha256.ts";

test("the hash is that of the standard, whatever the pieces are", () => {
	assert.equal(new Sha256().update(new TextEncoder().encode("abc")).hex(), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
	const b = randomBytes(300_000);
	for (const n of [0, 1, 55, 56, 63, 64, 65, 119, 120, 128, 300_000]) for (const piece of [1, 7, 64, 65, 4096]) {
		if (n / piece > 10_000) continue;
		const h = new Sha256();
		for (let at = 0; at < n; at += piece) h.update(b.subarray(at, Math.min(n, at + piece)));
		assert.equal(h.hex(), createHash("sha256").update(b.subarray(0, n)).digest("hex"), `${n} bytes in pieces of ${piece}`);
	}
});
