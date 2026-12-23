// SPDX-License-Identifier: 0BSD
// Real Debian clients and sshd. Only the reverse relay and its node are doubles.
// SHARE_DISTRO=/path/to/debian.erofs node --test net/test/guest-copy.test.ts
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import https from "node:https";
import type { IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { createKernel, NetStack } from "unkernel";
// @ts-expect-error: the package has no types.
import { WebSocketServer } from "ws";
import { guestNet } from "../src/guest.ts";
import { nodeSockets } from "../src/node.ts";
import { refused } from "../src/refuse.ts";

interface Peer {
	on(event: "message", callback: (data: Buffer, binary: boolean) => void): void;
	on(event: "close" | "error", callback: () => void): void;
	send(data: string | Uint8Array, callback?: (error?: Error) => void): void;
	close(code?: number, reason?: string): void;
	terminate(): void;
	pause(): void;
	resume(): void;
}

const image = process.env.SHARE_DISTRO;
test("a Debian SFTP copy crosses a capped reverse relay, resumes a cut and verifies both directions", { skip: !image && "SHARE_DISTRO is not set", timeout: 360_000 }, async (t) => {
	const dir = mkdtempSync(path.join(tmpdir(), "reverse-copy-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const pem = path.join(dir, "cert.pem"), key = path.join(dir, "key.pem");
	execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "1",
		"-subj", "/CN=relay.test", "-addext", "subjectAltName=DNS:relay.test", "-keyout", key, "-out", pem], { stdio: "ignore" });
	const server = https.createServer({ key: readFileSync(key), cert: readFileSync(pem) });
	const ws = new WebSocketServer({ server, maxPayload: 65536, perMessageDeflate: false });
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const port = (server.address() as AddressInfo).port;
	t.after(() => { for (const peer of ws.clients) peer.terminate(); ws.close(); server.close(); });
	const backend = guestNet(nodeSockets());
	const vm = await createKernel({ distro: image!, memoryMiB: 448, net: new NetStack({ hostLoopback: true, backend: {
		lookup: async () => [], connect: (a, ev) => a.host === "127.0.0.1" && a.port === port ? backend.connect(a, ev) : refused(ev, new Error("outside the test")),
	} }) });
	t.after(() => { vm.stop(); backend.close(); });
	let cut = true, cutUpload = false, peak = 0, caps = 0, largestDownload = 0, largestUpload = 0;
	const pair = "p-" + "12".repeat(16), token = "local-test-token";
	ws.on("connection", (peer: Peer, req: IncomingMessage) => {
		peer.on("error", () => {});
		if (req.url !== `/v1/connect/${pair}` || req.headers["x-relay-token"] !== token) return peer.close(1008);
		void bridge(peer).catch(() => peer.terminate());
	});
	async function bridge(peer: Peer): Promise<void> {
		const tcp = await vm.connect(1022);
		const reader = tcp.readable.getReader(), writer = tcp.writable.getWriter();
		let gone = false, queued = 0, sent = 0, uploaded = 0, drain = Promise.resolve();
		peer.on("close", () => {
			gone = true;
			void reader.cancel().catch(() => {});
			void writer.abort().catch(() => {});
		});
		peer.on("message", (data, binary) => {
			if (!binary) return peer.close(1003);
			peer.pause();
			void writer.write(data).then(() => {
				uploaded += data.length;
				largestUpload = Math.max(largestUpload, uploaded);
				if (cutUpload && uploaded >= 1048576) {
					cutUpload = false;
					peer.terminate();
				} else if (!gone) peer.resume();
			}, () => peer.terminate());
		});
		peer.send('{"type":"ready"}');
		for (;;) {
			const { done, value } = await reader.read();
			if (done || gone) break;
			for (let at = 0; at < value.length; at += 65536) {
				const part = value.slice(at, at + 65536);
				queued += part.length;
				peak = Math.max(peak, queued);
				if (queued > 1048576) { caps++; peer.close(1011, "relay backpressure"); return; }
				drain = drain.then(async () => {
					if (gone) return;
					await sleep(2);
					if (gone) return;
					await new Promise<void>((resolve, reject) => peer.send(part, (e) => e ? reject(e) : resolve()));
					queued -= part.length;
					sent += part.length;
					largestDownload = Math.max(largestDownload, sent);
					if (cut && sent >= 600000) { cut = false; peer.terminate(); }
				}).catch(() => peer.terminate());
			}
		}
		await drain;
		if (!gone) peer.close(1000);
	}
	const root = "/tmp/copy-check";
	async function sh(command: string, input = "") {
		return vm.exec("sh", ["-c", command], { user: "root", input });
	}
	async function must(command: string, input = "") {
		const r = await sh(command, input);
		assert.equal(r.exitCode, 0, r.stderr.replace(/[A-Za-z0-9_+/=-]{60,}/g, "[omitted]").slice(-1500));
		return r.stdout.trim();
	}
	await must(`umask 077; mkdir ${root}; echo '10.0.2.2 relay.test' >> /etc/hosts`);
	for (const file of ["guest/bunix-share", "share/ssh.sh", "share/copy.py"]) {
		await must(`cat > ${root}/${path.basename(file)}`, readFileSync(path.join(import.meta.dirname, "..", file), "utf8"));
	}
	await must(`cat > ${root}/ca.pem`, readFileSync(pem, "utf8"));
	await must(`cat > ${root}/podnet && chmod 700 ${root}/podnet`, `#!/bin/sh
if [ "$1 $2" = 'relay pair' ]; then
	echo '{"name":"${pair}","connect_token":"${token}","relay":"https://relay.test:${port}","expires":2000000000000}'
fi
`);
	await must(`cd ${root} && PATH=$PWD:$PATH BUNIX_USER=user sh bunix-share ssh > login && chmod 600 login`);
	await must("head -c 20971527 /dev/urandom > /home/user/source.bin && chmod 644 /home/user/source.bin");
	const copy = `cd ${root} && export SSL_CERT_FILE=$PWD/ca.pem BUNIX_CODE="$(sed -n '/^[A-Za-z0-9_-]\\{100,\\}$/p' login)" && python3 copy.py`;
	const first = await sh(`${copy} get source.bin download`);
	assert.notEqual(first.exitCode, 0);
	assert.equal(cut, false, "the first download did not reach the planned cut");
	const partial = Number(await must(`cd ${root} && test ! -e download && set -- .bunix-copy-*/part && wc -c < "$1"`));
	assert.ok(partial > 0 && partial < 20971527);
	await must(`${copy} resume .bunix-copy-*`);
	cutUpload = true;
	const upload = await sh(`${copy} put download returned.bin`);
	assert.notEqual(upload.exitCode, 0);
	assert.equal(cutUpload, false, "the upload did not reach the planned cut");
	const saved = Number(await must(`cd /home/user && test ! -e returned.bin && set -- .bunix-copy-*/part && wc -c < "$1"`));
	assert.ok(saved > 0 && saved < 20971527);
	await must(`${copy} resume .bunix-copy-*`);
	assert.ok(largestUpload >= 20971527 - saved && largestUpload < 20971527,
		`the resumed upload sent ${largestUpload} bytes including framing`);
	t.diagnostic(`upload saved ${saved} bytes at the cut and sent ${largestUpload} on the resumed wire`);
	await must(`cmp /home/user/source.bin ${root}/download && cmp ${root}/download /home/user/returned.bin`);
	await must(`printf literal > '/home/user/report [1].txt'; printf other > '/home/user/report 1.txt'`);
	await must(`${copy} get 'report [1].txt' 'local [1].txt'`);
	await must(`${copy} put 'local [1].txt' 'returned [1].txt'`);
	await must(`cmp '/home/user/report [1].txt' '/home/user/returned [1].txt'`);

	// Both local inputs exist. Only the file reached through the link is the selected source.
	await must(`cd ${root} && mkdir -p project data/build && ln -s ../data/build project/current &&
		printf selected > data/input && printf decoy > project/input`);
	await must(`${copy} put project/current/../input selected-from-pc`);
	await must(`cmp ${root}/data/input /home/user/selected-from-pc`);
	await must(`${copy} get selected-from-pc project/current/../received`);
	await must(`cd ${root} && cmp data/input data/received && test ! -e project/received && test "$(cat project/input)" = decoy`);
	assert.equal(caps, 0);
	assert.ok(largestDownload >= 20971527 - partial && largestDownload < 20971527,
		`the resumed SSH session sent ${largestDownload} bytes including framing`);
	t.diagnostic(`20971527 bytes each way, ${partial} saved at the cut, ${largestDownload} on the resumed wire, peak relay queue ${peak} bytes`);

	// A separate native program reaches guest HTTP through OpenSSH's loopback forward.
	await must(`mkdir ${root}/www && echo tunnel-test > ${root}/www/index.html
		(cd ${root}/www && exec python3 -m http.server 18081 --bind 127.0.0.1) </dev/null >${root}/http.log 2>&1 &`);
	await must(`cd ${root}; export SSL_CERT_FILE=$PWD/ca.pem BUNIX_CODE="$(sed -n '/^[A-Za-z0-9_-]\\{100,\\}$/p' login)"
		sh ssh.sh -L127.0.0.1:18082:127.0.0.1:18081 -N </dev/null >forward.log 2>&1 &`);
	assert.equal(await must("for n in $(seq 100); do curl -fsS --max-time 2 http://127.0.0.1:18082/ 2>/dev/null && exit 0; sleep .1; done; exit 1"), "tunnel-test");
	t.diagnostic("native curl received the guest HTTP response through an SSH loopback forward");
});
