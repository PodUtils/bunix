// SPDX-License-Identifier: 0BSD
// Run against a packed site with the settings for relay-settings-page.ts.
// Use "streams --require-end" to require an error before the client timeout.
import assert from "node:assert/strict";
import { once } from "node:events";
import type { IncomingMessage } from "node:http";
// @ts-expect-error: this package has no types.
import { WebSocketServer } from "ws";
import { main, type Case } from "../../app/test/case.ts";

const route = (n: number) => "/relay-" + n + "/";
const base = "http://192.0.2.1/";
const curl = "curl --noproxy '*' --no-buffer --max-time 45 -fsS ";

// Hold one real guest loopback connection open across the link cleanup.
const loopback = `import socket
from pathlib import Path
with socket.socket() as server:
    server.bind(("127.0.0.1", 0))
    server.listen(1)
    with socket.create_connection(server.getsockname(), timeout=5) as client:
        peer, _ = server.accept()
        with peer:
            peer.settimeout(5)
            Path("/tmp/loop-ready").touch()
            with open("/tmp/loop-check") as command:
                assert command.readline().strip() == "check"
            client.sendall(b"G")
            assert peer.recv(1) == b"G"
            peer.sendall(b"K")
            assert client.recv(1) == b"K"
            print("kept")
`;

function transfers(rounds: number, cleanLinks: boolean): Case {
	return {
		options: { first(req, res, path) {
			if (path !== "/config.json") return false;
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ relay: "ws://localhost:" + req.socket.localPort + route(0) }));
			return true;
		} },
		async run(x) {
			const ws = new WebSocketServer({ server: x.s.server });
			const received: string[] = [], expected: string[] = [];
			const paths = new WeakMap<object, string>();
			ws.on("connection", (socket: {
				send(bytes: Buffer): void;
				on(event: "message", fn: (bytes: Buffer) => void): void;
			}, req: IncomingMessage) => {
				paths.set(socket, req.url!);
				socket.send(Buffer.from([3, 0, 0, 0, 0, 64, 0, 0, 0]));
				socket.on("message", bytes => {
					if (bytes[0] !== 2) return;
					const marker = /^GET \/(held\d+|fresh\d+) HTTP\//.exec(bytes.subarray(5).toString())?.[1];
					if (!marker) return;
					const body = req.url + marker;
					received.push(body);
					// Leave one byte outstanding for the reader that crosses the return.
					const size = body.length + Number(marker.startsWith("held"));
					const reply = Buffer.from("HTTP/1.1 200 OK\r\nContent-Length: " + size + "\r\n\r\n" + body);
					socket.send(Buffer.concat([bytes.subarray(0, 5), reply]));
				});
			});
			try {
				let tab = await x.first();
				await tab.waitRunning();
				if (cleanLinks) {
					await tab.must("mkfifo /tmp/loop-check && (timeout 120 python3 -c '" + loopback +
						"' </dev/null >/tmp/loop-result 2>&1 &)");
					await tab.must("timeout 10 sh -c 'until test -f /tmp/loop-ready; do sleep 0.1; done'");
				}
				let other = await x.tab();
				await other.waitView("other");
				for (let n = 1; n <= rounds; n++) {
					const file = "/tmp/relay-stream-" + n, held = "held" + n, fresh = "fresh" + n;
					await tab.p.click("#s-net");
					await tab.p.fill("#relay", new URL(route(n), x.s.url.replace("http:", "ws:")).href);
					await tab.p.click("#relay-ok");
					await tab.must("(" + curl + base + held + " >" + file + "; echo $? >" + file + ".exit) </dev/null >/dev/null 2>&1 &");
					const prefix = route(n - 1) + held;
					await tab.must("timeout 10 sh -c 'until grep -qx " + prefix + " " + file + " 2>/dev/null; do sleep 0.1; done'");
					await tab.must("test ! -e " + file + ".exit");
					expected.push(prefix);
					await other.p.click("#take");
					assert.equal((await other.waitRunning()).how, "resumed");
					assert.equal(await other.must("cat " + file), prefix);
					if (cleanLinks) {
						// Exercise the guest operation separately from the normal page.
						const ended = await other.must("/usr/lib/podos/guest-links");
						assert.match(ended, /^[1-9]\d*$/);
						await other.must("timeout 10 sh -c 'echo check >/tmp/loop-check && " +
							"until grep -qx kept /tmp/loop-result; do sleep 0.1; done'");
						x.note("Guest cleanup reported " + ended + " closed. The existing guest loopback connection answered.");
					}
					assert.equal(await other.must(curl + base + fresh), route(n) + fresh);
					expected.push(route(n) + fresh);
					assert.deepEqual(received, expected);
					await tab.waitView("other");
					const closed = [];
					for (const socket of ws.clients) {
						if (paths.get(socket) === route(n - 1)) {
							closed.push(once(socket, "close", { signal: AbortSignal.timeout(5000) }));
						}
					}
					await Promise.all(closed);
					console.log("Return", n, "kept the prefix and closed the old relay sockets.");
					[tab, other] = [other, tab];
				}
				// Each reader has its own time limit, including the last one.
				const status = await tab.must("for n in $(seq " + rounds + "); do f=/tmp/relay-stream-$n; " +
					"while test ! -s $f.exit; do sleep 0.25; done; cat $f.exit $f; echo; done", "user", 65_000);
				const lines = status.trimEnd().split("\n");
				assert.equal(lines.length, 2 * rounds);
				const exits = new Map<string, number>();
				for (let n = 1; n <= rounds; n++) {
					const code = lines[2 * n - 2]!;
					assert.match(code, /^(18|28|56)$/);
					assert.equal(lines[2 * n - 1], route(n - 1) + "held" + n);
					exits.set(code, (exits.get(code) ?? 0) + 1);
				}
				assert.deepEqual(received, expected);
				x.note("Partial replies on the old relay: " + rounds + ". Each first request after return passed.");
				x.note("Old curl exit counts (18 incomplete, 28 timeout, 56 receive error): " + JSON.stringify(Object.fromEntries(exits)));
				if (cleanLinks || process.argv.includes("--require-end")) {
					assert.equal(exits.get("28") ?? 0, 0, "Every old reader must hear the end before its own deadline");
				}
			} finally {
				for (const socket of ws.clients) socket.terminate();
				ws.close();
			}
		},
	};
}

await main({ streams: transfers(20, false), reader: transfers(1, false), cleanup: transfers(1, true) });
