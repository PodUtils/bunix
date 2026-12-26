// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type * as SDK from "unkernel";
import { first, next, routeWorker } from "./relay-settings-worker.ts";

const image = process.env.RELAY_CHANGE_IMAGE;
const digest = "8802abaf6290bfead2d5d497293b08c939e00a35741b7eec36be1dfb7186a419";

// Run only inside the disposable Debian guest. Accept one connection from vm.connect.
const sshServer = String.raw`import os
from pathlib import Path
import socket
import subprocess

Path("/run/sshd").mkdir(exist_ok=True)
subprocess.run(["useradd", "-M", "-p", "", "relaytest"], check=True)
# Give this server an ephemeral identity in anonymous guest memory.
fd = os.memfd_create("ssh-fixture", 0)
os.fchmod(fd, 0o600)
subprocess.run(["openssl", "genpkey", "-algorithm", "EC", "-pkeyopt",
                "ec_paramgen_curve:P-256"], check=True, stdout=fd)
os.lseek(fd, 0, os.SEEK_SET)
with socket.socket() as listener:
    listener.bind(("127.0.0.1", 2222))
    listener.listen(1)
    listener.settimeout(30)
    Path("/run/relay-listening").touch()
    connection, _ = listener.accept()
with connection:
    subprocess.run(["/usr/sbin/sshd", "-i", "-e", "-f", "/dev/null",
                    "-h", f"/proc/{os.getpid()}/fd/{fd}",
                    "-o", "AllowUsers relaytest", "-o", "PermitEmptyPasswords=yes",
                    "-o", "DisableForwarding=yes", "-o",
                    'ForceCommand=echo session ready; read end; test "$end" = done'],
                   stdin=connection, stdout=connection, check=True, timeout=40)
`;

for (const withSSH of [false, true]) test(withSSH
	? "Debian keeps an SSH session and download through relay settings edits"
	: "Debian completes a download and uses the saved relay after restart", {
	skip: !image && "RELAY_CHANGE_IMAGE is not set", timeout: 120_000,
}, async t => {
	const hash = createHash("sha256");
	for await (const part of createReadStream(image!)) hash.update(part);
	assert.equal(hash.digest("hex"), digest);
	const sdk: typeof SDK = await import(new URL("../../app/.work/sdk/js/node.ts", import.meta.url).href);
	let finishHTTP: (() => void) | undefined;
	let vm: Awaited<ReturnType<typeof sdk.createKernel>>;
	const w = routeWorker(server => ({
		lookup: async () => [],
		connect(addr, events) {
			assert.equal(addr.host, "192.0.2.1");
			queueMicrotask(() => events.onConnect());
			if (addr.port === 80) {
				let answered = false;
				return {
					buffered: 0, pause() {}, resume() {}, end() {}, destroy() {},
					write() {
						if (answered) return;
						answered = true;
						if (server === first) finishHTTP = () => events.onData(Buffer.from("-end"));
						const response = server === first ? "Content-Length: 9\r\n\r\nfirst" : "Content-Length: 5\r\n\r\nfresh";
						queueMicrotask(() => events.onData(Buffer.from("HTTP/1.1 200 OK\r\n" + response)));
					},
				};
			}
			assert.equal(addr.port, 22);
			// The double sends port 22 to the SSH server in this test guest.
			const far = vm.connect(2222);
			const writer = far.then(s => s.writable.getWriter());
			const fail = (error: Error) => events.onClose(error);
			void writer.catch(fail);
			void far.then(async s => {
				const reader = s.readable.getReader();
				for (;;) {
					const { done, value } = await reader.read();
					if (done) break;
					events.onData(value);
				}
				events.onEnd();
			}).catch(fail);
			return {
				buffered: 0, pause() {}, resume() {},
				write(b) { void writer.then(w => w.write(b)).catch(fail); },
				end() { void writer.then(w => w.close()).catch(fail); },
				destroy() { void far.then(s => s.close()).catch(() => {}); },
			};
		},
	}), sdk.NetStack);
	t.after(() => w.close());
	w.route(first);
	w.open();
	const kernel = await sdk.loadKernelModule(process.env.RELAY_CHANGE_KERNEL ?? sdk.bundledKernelUrl);
	const template = sdk.bundledBoot(kernel).datadisk;
	assert.ok(template, "the release kernel must contain the data disk template");
	const dir = await mkdtemp(join(tmpdir(), "relay-restart-"));
	const path = join(dir, "data.img");
	t.after(async () => {
		if (vm) { vm.stop(); await vm.exited; }
		await rm(dir, { recursive: true, force: true });
	});
	await sdk.createImageFromKwsparse(path, template);
	const options = { distro: image!, memoryMiB: 448, kernel, disks: [{ kind: "file" as const, path }] };
	vm = await sdk.createKernel({ ...options, net: w.attach().guest });
	const sh = (s: string, timeout = 30_000) => vm.exec("/bin/sh", ["-c", s], { timeout, user: "root" });
	assert.equal((await sh("mountpoint -q /data && echo saved >/data/relay-restart-control")).exitCode, 0);
	if (withSSH) {
		const setup = await vm.exec("/bin/sh", ["-c", "cat >/tmp/relay-ssh.py && (python3 /tmp/relay-ssh.py </dev/null >/dev/null 2>/tmp/relay-ssh.log &)"
			+ "; for i in $(seq 100); do test -f /run/relay-listening && exit 0; sleep 0.1; done; cat /tmp/relay-ssh.log; exit 1"], { user: "root", input: sshServer, timeout: 20_000 });
		assert.equal(setup.exitCode, 0, setup.stdout + setup.stderr);
	}
	const http = sh("curl --noproxy '*' -sS --no-buffer http://192.0.2.1/ >/tmp/partial");
	const ssh = withSSH ? sh("mkfifo /tmp/relay-input; exec 3<>/tmp/relay-input; ssh -F /dev/null -o BatchMode=yes -o IdentityFile=none -o UserKnownHostsFile=/dev/null -o StrictHostKeyChecking=no relaytest@192.0.2.1 ready </tmp/relay-input >/tmp/ssh-ready") : undefined;
	const ended = Promise.all([http, ssh]);
	void ended.catch(() => {});
	const sshReady = withSSH ? " && grep -q 'session ready' /tmp/ssh-ready" : "";
	const ready = await sh(`for i in $(seq 150); do if test "$(cat /tmp/partial 2>/dev/null)" = first${sshReady}; then exit 0; fi; sleep 0.1; done; exit 1`);
	assert.equal(ready.exitCode, 0, ready.stderr || (withSSH ? (await sh("cat /tmp/relay-ssh.log")).stdout : "no partial download"));
	for (let i = 0; i < 20; i++) w.route(i === 19 ? next : next + i);
	assert.ok(finishHTTP);
	finishHTTP();
	if (withSSH) {
		assert.equal((await sh("echo done >/tmp/relay-input")).exitCode, 0);
	}
	const [download, session] = await ended;
	assert.equal(download.exitCode, 0, download.stderr);
	if (withSSH) {
		assert.ok(session);
		assert.equal(session.exitCode, 0, session.stderr);
	}
	assert.equal((await sh("cat /tmp/partial")).stdout, "first-end");
	assert.equal((await sh("sync")).exitCode, 0);
	assert.ok(await vm.sync({ timeout: 10_000 }), "the data disk must finish its writes");
	vm.stop();
	await vm.exited;
	const start = performance.now();
	w.open();
	vm = await sdk.createKernel({ ...options, net: w.attach().guest });
	const fresh = await sh("cat /data/relay-restart-control && curl --noproxy '*' -fsS --max-time 5 http://192.0.2.1/");
	assert.deepEqual([fresh.exitCode, fresh.stdout], [0, "saved\nfresh"]);
	t.diagnostic(`20 edits. Curl exit 0. SSH ${withSSH ? "exit 0" : "omitted"}. Data disk marker kept. First HTTP reply after restart in ${Math.round(performance.now() - start)} ms.`);
});

test("a machine saved during a change uses the saved relay when restored in a new worker", {
	skip: !image && "RELAY_CHANGE_IMAGE is not set", timeout: 120_000,
}, async t => {
	const sdk: typeof SDK = await import(new URL("../../app/.work/sdk/js/node.ts", import.meta.url).href);
	const contacted: string[] = [];
	const worker = () => routeWorker(server => ({
		lookup: async () => [],
		connect(_addr, events) {
			contacted.push(server);
			queueMicrotask(() => events.onConnect());
			const body = server === first ? "first" : "fresh";
			return {
				buffered: 0, end() {}, destroy() {}, pause() {}, resume() {},
				write() { queueMicrotask(() => events.onData(Buffer.from("HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\n" + body))); },
			};
		},
	}), sdk.NetStack);
	const source = worker(), target = worker();
	t.after(() => { source.close(); target.close(); });
	source.route(first);
	source.open();
	const { guest } = source.attach();
	const options = { distro: image!, memoryMiB: 448, ...(process.env.RELAY_CHANGE_KERNEL && { kernel: process.env.RELAY_CHANGE_KERNEL }) };
	let vm = await sdk.createKernel({ ...options, net: guest });
	t.after(async () => { vm.stop(); await vm.exited; });
	// The SDK can run a shell before Linux has its first route.
	const before = await vm.exec("/bin/sh", ["-c",
		"echo saved >/tmp/save-control && curl --noproxy '*' -fsS --max-time 5 "
		+ "--retry 3 --retry-all-errors --retry-delay 1 --retry-max-time 12 http://192.0.2.1/",
	], { timeout: 20_000 });
	assert.deepEqual([before.stdout, before.exitCode], ["first", 0], before.stderr);
	assert.deepEqual(contacted, [first]);
	await guest.pause();
	const saving = vm.snapshot({ stop: true, dropCaches: true });
	source.route(next);
	const restore = await saving;
	await vm.exited;

	target.route(next);
	target.open();
	vm = await sdk.createKernel({ ...options, restore, net: target.attach().guest });
	const check = await vm.exec("/bin/sh", ["-c", "cat /tmp/save-control && curl --noproxy '*' -fsS --max-time 6 http://192.0.2.1/"], { timeout: 20_000 });
	assert.deepEqual([check.stdout.trim(), check.exitCode], ["saved\nfresh", 0], check.stderr || "restored file and HTTP reply");
	assert.deepEqual(contacted, [first, next]);
	t.diagnostic("The restored file contained saved. The restored Linux sent its control on the new relay.");
});
