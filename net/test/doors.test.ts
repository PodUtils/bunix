// SPDX-License-Identifier: 0BSD
// The SOCKS5 ports of the ways out, with bytes in each cut.
import assert from "node:assert/strict";
import { test } from "node:test";
import { doorPorts, request, wansFile, withDoors } from "../src/doors.ts";
import { guestNet } from "../src/guest.ts";
import { NetError } from "../src/transport.ts";
import { Guest, Memory, ticks } from "./memory.ts";

const HELLO = [5, 1, 0], NAME = [5, 1, 0, 3, 11, ...Buffer.from("example.org"), 1, 187];
function rig() {
	const main = new Memory(), way = new Memory(), backend = guestNet(withDoors(main, { office: 1081 }, (n) => (n === "office" ? way : undefined)), { eagerPorts: [], window: { first: 65536 } });
	return { main, way, connect(host = "127.0.0.1", port = 1081) {
		const guest = new Guest(), conn = (guest.closes = backend.connect({ host, port }, guest));
		return { guest, conn };
	} };
}
const OK = [5, 0, 5, 0, 0, 1, 0, 0, 0, 0, 0, 0];

test("a connection through a door, with its bytes in each cut", async () => {
	const all = Uint8Array.from([...HELLO, ...NAME, ...Buffer.from("GET /")]);
	for (let cut = 1; cut < all.length; cut++) {
		const { way, main, connect } = rig(), { guest, conn } = connect();
		await ticks();
		conn.write(all.slice(0, cut));
		conn.write(all.slice(cut));
		await ticks();
		const far = way.far[0]!;
		assert.deepEqual([far.target.host, far.target.port, Buffer.concat(far.got).toString(), main.far.length], ["example.org", 443, "GET /", 0]);
		far.events.opened();
		far.write(new Uint8Array(200_000).fill(7));
		far.end();
		conn.end();
		await ticks();
		assert.deepEqual([...Buffer.concat(guest.parts).subarray(0, 12)], OK);
		assert.deepEqual([guest.bytes, conn.buffered, guest.log], [200_012, 0, ["connect", "end", "close"]]);
	}
});

test("a refused target, a command that a door does not have, and a port with no door", async () => {
	const { way, connect } = rig(), one = connect(), two = connect(), none = connect("127.0.0.1", 9);
	await ticks();
	one.conn.write(Uint8Array.from([...HELLO, ...NAME]));
	way.far[0]!.events.closed(new NetError("ECONNREFUSED", "no"));
	assert.deepEqual([one.guest.parts[1]![1], one.guest.log], [5, ["connect", "end", "close"]]);
	two.conn.write(Uint8Array.from([...HELLO, 5, 3, 0, 1, 0, 0, 0, 0, 0, 0]));
	assert.equal(two.guest.parts[1]![1], 7);
	assert.equal((none.guest.error as NetError).code, "ECONNREFUSED");
});

test("other hosts go their way, and each form of an address is read", async () => {
	const { main, connect } = rig();
	connect("192.0.2.1", 1081);
	assert.equal(main.far[0]!.target.host, "192.0.2.1");
	const four = request(Uint8Array.from([5, 1, 0, 1, 192, 0, 2, 7, 0, 80])), six = request(Uint8Array.from([5, 1, 0, 4, 0x20, 1, 0xd, 0xb8, ...new Array(11).fill(0), 1, 0, 80]));
	assert.ok(typeof four === "object" && four.target.host === "192.0.2.7" && four.target.port === 80);
	assert.ok(typeof six === "object" && six.target.host === "2001:db8:0:0:0:0:0:1");
});

test("a port stays with the name of its way", () => {
	const first = doorPorts(["relay", "office"]);
	assert.deepEqual(first, { relay: 1081, office: 1082 });
	assert.deepEqual(doorPorts(["office", "relay"], first), first, "a new order");
	const less = doorPorts(["office"], first), more = doorPorts(["phone", "office"], less);
	assert.deepEqual(more, { relay: 1081, office: 1082, phone: 1083 }, "a new way does not take the port of one that is gone");
	assert.equal(doorPorts(["relay", "phone", "office"], more).relay, 1081, "and that one gets it back");
	assert.equal(wansFile(more, ["phone", "office"]), "phone 1083 socks5h://10.0.2.2:1083\noffice 1082 socks5h://10.0.2.2:1082\n");
});

test("a guest that ends before its request is complete hears the end, and a door shows a way with no flow control", async () => {
	const { main, way, connect } = rig(), { guest, conn } = connect();
	await ticks();
	conn.write(Uint8Array.from(HELLO));
	conn.end();
	await ticks();
	assert.deepEqual(guest.log, ["connect", "end", "close"]);
	const all = withDoors(main, { office: 1081 }, () => way);
	assert.equal(all.bounded, true);
	way.bounded = false;
	assert.equal(all.bounded, false);
});
