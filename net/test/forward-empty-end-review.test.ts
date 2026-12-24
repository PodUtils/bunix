// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { forward } from "../src/forward.ts";
import { END } from "../src/forward-wire.ts";
import { reset, Socket } from "./relay-double.ts";

afterEach(reset);

async function flush(): Promise<void> {
	for (let i = 0; i < 80; i++) await Promise.resolve();
}

for (const mode of ["before hello", "payload and end", "end only", "end write rejected", "end write pending"] as const) {
	test(`relay loss with ${mode} delivers the guest's EOF at most once`, async (t) => {
		t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
		const openNext = async () => {
			await flush();
			t.mock.timers.tick(Socket.takesMs);
			await flush();
		};
		Socket.endFrame = mode !== "before hello";
		const way = forward({
			hosts: () => ["first.invalid", "second.invalid"],
			token: async () => Socket.good,
			resolve: async () => ({ addresses: [], ttl: 1 }),
		});
		t.after(() => way.close());
		const events: string[] = [];
		const channel = way.open({ proto: "tcp", host: "192.0.2.1", port: 4321 }, 1024, {
			opened: () => events.push("open"), sent() {}, data() {},
			ended: () => events.push("end"), closed: (error) => events.push(error?.code ?? "close"),
		});
		await openNext();
		const first = Socket.all[0]!;
		assert.deepEqual(events, ["open"]);
		if (mode === "payload and end") channel.send(Uint8Array.of(65));
		first.rejectWrites = mode === "end write rejected";
		first.stuck = mode === "end write pending";
		channel.end();
		await flush();
		const delivered = mode === "payload and end" || mode === "end only";
		assert.deepEqual(first.texts, delivered ? [END] : []);
		assert.equal(first.got, mode === "payload and end" ? "A" : "");

		Socket.endFrame = true;
		if (first.left === null) first.end(1011, "Network connection lost.");
		await openNext();
		// A second target would process another EOF and finish successfully.
		Socket.all[1]?.end(1000, "target closed");
		first.go();
		await flush();
		const safeRetry = mode === "before hello";
		const deliveries = Socket.all.flatMap((socket) => socket.texts);
		assert.deepEqual({
			connections: Socket.all.length, deliveries, events,
		}, {
			connections: safeRetry ? 2 : 1,
			deliveries: mode === "end write rejected" ? [] : [END],
			events: safeRetry ? ["open", "end", "close"] : ["open", "ECONNRESET"],
		});
	});
}
