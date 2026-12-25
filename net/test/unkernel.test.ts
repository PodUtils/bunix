// SPDX-License-Identifier: 0BSD
// Against the published unkernel package: the types fit, its Wisp client
// works as a transport, and a real Linux guest uses the backend. The guest
// needs an image with wget and either nc or Python 3.

import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import net from "node:net";
import { after, test } from "node:test";
// @ts-expect-error: the package has no types.
import { logging, server as wisp } from "@mercuryworkshop/wisp-js/server";
import * as uk from "unkernel";
import { fromBackend, guestNet, type GuestNet } from "../src/index.ts";
import { nodeSockets } from "../src/node.ts";
import type { NetBackend } from "../src/unkernel.ts";
import { Guest } from "./memory.ts";

const host = "127.0.0.1", closers: (() => void)[] = [];
after(() => { for (const close of closers) close(); });

async function listen(server: net.Server | http.Server): Promise<number> {
	server.listen(0, host);
	await once(server, "listening");
	closers.push(() => server.close());
	return (server.address() as net.AddressInfo).port;
}

/** A server that answers after the end of its input. */
const answers = () => listen(net.createServer({ allowHalfOpen: true }, (s) => {
	let got = "";
	s.on("error", () => {}).on("data", (d) => { got += d; }).on("end", () => s.end(`got ${got}`));
}));

async function wispNet(): Promise<GuestNet> {
	logging.set_level(logging.ERROR);
	Object.assign(wisp.options, { allow_loopback_ips: true, allow_private_ips: true });
	const server = http.createServer();
	server.on("upgrade", (req, socket, head) => wisp.routeRequest(req, socket, head));
	const port = await listen(server);
	return guestNet(fromBackend(uk.wispBackend(`ws://${host}:${port}/`)), { eagerPorts: [] });
}

test("the types of unkernel and ours are the same", () => {
	const ours: uk.NetBackend = guestNet(nodeSockets());
	const theirs: NetBackend = uk.directBackend();
	assert.ok(new uk.NetStack({ backend: ours }));
	assert.ok(theirs.connect);
});

test("the Wisp client of unkernel is a transport", async () => {
	const echo = await listen(net.createServer((s) => { s.on("error", () => {}).pipe(s); }));
	const backend = await wispNet(), guest = new Guest();
	const conn = backend.connect({ host, port: echo }, guest);
	await guest.until(() => guest.log.includes("connect"));
	const sent = Buffer.alloc(3 << 20, "wisp");
	for (let i = 0; i < sent.length; i += 16384) conn.write(new Uint8Array(sent.subarray(i, i + 16384)));
	await guest.until(() => guest.bytes === sent.length);
	assert.ok(Buffer.concat(guest.parts).equals(sent));
	assert.equal(conn.buffered, 0);
	conn.destroy();
	backend.close();
});

const distro = process.env.UNKERNEL_DISTRO;
test("a Linux guest: half-close, a download and many connections", { skip: distro ? false : "UNKERNEL_DISTRO is not set" }, async () => {
	const answer = await answers();
	const web = await listen(http.createServer((_q, r) => { r.end(Buffer.alloc(1 << 20, "x")); }));
	const backend = guestNet(nodeSockets());
	const vm = await uk.createKernel({ distro: distro!, memoryMiB: 256, net: new uk.NetStack({ backend, hostLoopback: true }) });
	closers.push(() => vm.stop());
	const sh = async (line: string) => {
		const r = await vm.exec("sh", ["-c", line], { user: "root" });
		assert.equal(r.exitCode, 0, r.stderr);
		return r.stdout.trim();
	};
	const half = `import socket
with socket.create_connection(("10.0.2.2", ${answer}), timeout=20) as s:
	s.sendall(b"hi\\n")
	s.shutdown(socket.SHUT_WR)
	print(s.makefile().read(), end="")`;
	assert.equal(await sh(`if command -v python3 >/dev/null; then python3 -c '${half}'; else echo hi | nc 10.0.2.2 ${answer}; fi`), "got hi");
	assert.equal(await sh(`wget -qO- http://10.0.2.2:${web}/ | wc -c`), String(1 << 20));
	assert.equal(await sh(`for i in $(seq 40); do wget -qO- http://10.0.2.2:${web}/ | wc -c & done | sort | uniq -c`), `40 ${1 << 20}`);
	if (await sh("command -v python3 || true")) {
		const burst = `import asyncio
async def run():
	pairs = await asyncio.gather(*(asyncio.open_connection("10.0.2.2", ${answer}) for i in range(100)))
	async def exchange(i, reader, writer):
		message = str(i).encode()
		writer.write(message)
		await writer.drain()
		writer.write_eof()
		data = await reader.read()
		writer.close()
		await writer.wait_closed()
		return data == b"got " + message
	print(sum(await asyncio.gather(*(exchange(i, r, w) for i, (r, w) in enumerate(pairs)))))
asyncio.run(asyncio.wait_for(run(), 60))`;
		assert.equal(await sh(`python3 -c '${burst}'`), "100");
	}
	assert.equal(backend.stats().held, 0);
});
