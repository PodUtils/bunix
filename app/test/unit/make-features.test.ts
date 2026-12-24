// SPDX-License-Identifier: 0BSD
// The numbers of a feature come from the words of the package manager.

import assert from "node:assert/strict";
import { test } from "node:test";
import { found } from "../../features-found.ts";

test("a package trial distinguishes a confirmed zero download from a missing measurement", () => {
	assert.deepEqual(found(["dash is already the newest version (0.5.12-12).", "0 upgraded, 0 newly installed, 0 to remove and 0 not upgraded."], 1200, true), { bytes: 0, space: 0, seconds: 1 });
	assert.deepEqual(found(["Need to get 0 B/240 kB of archives.", "After this operation, 600 kB of additional disk space will be used."], 1800, true), { bytes: 0, space: 600_000, seconds: 2 });
	assert.throws(() => found(["Reading package lists..."], 500, true), /download/i);
});

test("the words of apt, old and new", () => {
	assert.deepEqual(found(["Reading package lists...", "Need to get 3,456 kB of archives.", "After this operation, 14.2 MB of additional disk space will be used.", "Fetched 3,456 kB in 2s (1,728 kB/s)"], 32_400), { bytes: 3_456_000, space: 14_200_000, seconds: 30 });
	assert.deepEqual(found(["  Download size: 120 MB / 121 MB", "  Space needed: 512 MB / 32.1 GB available", "Fetched 120 MB in 1min 5s (1,846 kB/s)"], 125_000), { bytes: 120e6, space: 512e6, seconds: 60 });
	assert.deepEqual(found([], 200), { bytes: 0, space: 0, seconds: 1 });
});
