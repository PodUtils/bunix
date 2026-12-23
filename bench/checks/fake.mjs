// SPDX-License-Identifier: 0BSD
// Checks for selftest.mjs with the target "fake".
export async function fake(c) {
	for (const id of ["fake-a", "fake-b", "fake-c"]) await c.timed(id, "true");
}
