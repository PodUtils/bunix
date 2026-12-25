// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { world } from "../../app/test/unit/session-world.ts";
import { settle } from "../../app/test/unit/fakes.ts";
import { CodedError } from "../src/codes.ts";

for (const cause of ["network", "event", "quiet"] as const) {
	test("periodic checkpoint after a park attempt: " + cause, async () => {
		const w = await world({ session: { times: { keepEvery: 4000 } } });
		await w.s.start();
		await settle();
		const m = w.made[0]!;
		Object.assign(m.stats, { jobs: [], quietSince: w.host.now() });
		let attempts = 0;
		const park = m.park.bind(m);
		m.park = async (...args) => {
			attempts++;
			if (cause === "quiet") return park(...args);
			throw new CodedError("save-cancelled", cause);
		};
		await w.host.pass(10_000);
		assert.ok(attempts > 0);
		assert.equal(m.state, cause === "quiet" ? "parked" : "running");
		const checkpoints = m.did.filter(x => x === "freeze").length;
		assert.equal(checkpoints, cause === "network" ? 2 : 0);
	});
}
