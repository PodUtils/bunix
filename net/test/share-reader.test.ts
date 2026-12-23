// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

test("a paused SSH consumer applies backpressure to a reverse download", { timeout: 10_000 }, async (t) => {
	const dir = mkdtempSync(path.join(tmpdir(), "bunix-reader-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const script = readFileSync(path.join(import.meta.dirname, "../share/ssh.sh"), "utf8");
	const road = script.split("cat << 'PERL'\n")[1]!.split("\nPERL\n")[0]!;
	writeFileSync(path.join(dir, "road"), road);
	writeFileSync(path.join(dir, "road.txt"), "relay.invalid\np-local\nlocal-test-token\n");
	// The child speaks the reverse wire protocol through pipes in place of a TLS socket.
	writeFileSync(path.join(dir, "openssl"), `#!/usr/bin/env python3
import base64, hashlib, os, pathlib, struct, sys
if "-help" in sys.argv:
	print("-verify_hostname")
	sys.exit()
headers = {}
while (line := sys.stdin.buffer.readline().strip()):
	if b":" in line:
		k, v = line.split(b":", 1)
		headers[k.lower()] = v.strip()
key = headers[b"sec-websocket-key"] + b"258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
out = sys.stdout.buffer
out.write(b"HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: " + base64.b64encode(hashlib.sha1(key).digest()) + b"\\r\\n\\r\\n")
ready = b'{"type":"ready"}'
mode = os.environ.get("REPLY", "")
if mode == "split":
	out.write(bytes((1,7)) + ready[:7] + bytes((128,len(ready)-7)) + ready[7:])
elif mode == "other":
	note = b'{"type":"note","details":{"type":"ready"}}'
	out.write(bytes((129,len(note))) + note)
else:
	out.write(bytes((129,len(ready))) + ready)
if mode:
	if mode == "error": out.write(b"\\x88\\x02\\x03\\xf3")
	if mode in ("split","other"): out.write(b"\\x88\\x02\\x03\\xe8")
	sys.exit()
part = b"x" * 32768
pathlib.Path(os.environ["START"]).touch()
for i in range(128):
	out.write(struct.pack(">BBH", 130, 126, len(part)) + part)
out.flush()
pathlib.Path(os.environ["SENT"]).touch()
out.write(b"\\x88\\x02\\x03\\xe8")
`, { mode: 0o700 });
	const start = path.join(dir, "start"), sent = path.join(dir, "sent");
	const child = spawn("perl", [path.join(dir, "road"), "go", dir], {
		env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, START: start, SENT: sent }, stdio: ["pipe", "pipe", "ignore"],
	});
	t.after(() => child.kill("SIGTERM"));
	const closed = once(child, "close");
	for (let i = 0; i < 200 && !existsSync(start); i++) await sleep(10);
	assert.ok(existsSync(start), "the peer did not start");
	await sleep(400);
	const sentWhilePaused = existsSync(sent);
	let bytes = 0;
	for await (const chunk of child.stdout) bytes += chunk.length;
	assert.deepEqual(await closed, [0, null]);
	assert.equal(bytes, 4 << 20);
	assert.equal(sentWhilePaused, false, "the TLS peer sent all four MiB while SSH read nothing");
	for (const [reply, expected] of [["error", 69], ["eof", 69], ["split", 0], ["other", 69]] as const) {
		const peer = spawn("perl", [path.join(dir, "road"), "go", dir], {
			env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, REPLY: reply }, stdio: ["pipe", "ignore", "ignore"],
		});
		t.after(() => peer.kill("SIGTERM"));
		const [exit] = await once(peer, "close");
		assert.equal(exit, expected, reply);
	}
});
