// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { guestNet } from "../src/guest.ts";
import { Guest, Memory } from "./memory.ts";

test("200 stopped readers fit inside the reserved budget on a 4 GB PC", () => {
	const memory = new Memory(), total = 8 << 20;
	const net = guestNet(memory, { window: { total, first: 256 << 10, most: 2 << 20 } });
	try {
		for (let i = 0; i < 200; i++) net.connect({ host: "192.0.2.1", port: 22 }, new Guest()).pause();
		assert.equal(memory.far.length, 200);
		const granted = memory.far.reduce((n, f) => n + f.credit, 0);
		assert.ok(granted <= total, `${granted} bytes granted from ${total}`);
		assert.ok(memory.far.every((f) => f.credit > 0));
		for (const far of memory.far) far.write(new Uint8Array(far.credit));
		assert.equal(net.stats().held, granted);
	} finally { net.close(); }
});

test("an established connection whose backend never responds releases its reservation", (t) => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
	const memory = new Memory(), net = guestNet(memory), guest = new Guest();
	t.after(() => net.close());
	net.connect({ host: "192.0.2.1", port: 22 }, guest);
	memory.far[0]!.events.opened();
	t.mock.timers.tick(24 * 60 * 60 * 1000);
	assert.deepEqual(guest.log, ["connect", "error"]);
	assert.ok(memory.far[0]!.reset);
	assert.equal(net.stats().windows, 0);
});

test("a replaced network closes its datagrams even when the backend is silent", () => {
	const memory = new Memory(), net = guestNet(memory), events: string[] = [];
	const sock = net.udp({ host: "192.0.2.1", port: 53 }, {
		onMessage: () => events.push("data"), onClose: (error) => events.push(error ? "error" : "close"),
	});
	net.close();
	memory.far[0]!.events.data(Uint8Array.of(1));
	sock.send(Uint8Array.of(2));
	sock.close();
	assert.deepEqual(events, ["error"]);
	assert.equal(memory.far[0]!.got.length, 0);
	assert.ok(memory.far[0]!.reset);
});
