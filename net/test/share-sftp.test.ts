// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const client = path.resolve(import.meta.dirname, "../share/ssh.sh");

/** A public test fixture. No relay accepts it. */
function shareCode(): string {
	const field = (s: string) => Buffer.concat([Buffer.of(s.length), Buffer.from(s)]);
	const body = Buffer.concat([Buffer.of(1), Buffer.alloc(112), field("test-token"), field("relay.invalid"), field("guest")]);
	return Buffer.concat([body, createHash("sha256").update(body).digest().subarray(0, 4)]).toString("base64url");
}

test("file copies use the pinned SSH host and leave room in the reverse relay", (t) => {
	const dir = mkdtempSync(path.join(tmpdir(), "share-sftp-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const batch = path.join(dir, "copy commands");
	writeFileSync(batch, "get example.bin\n");
	for (const name of ["ssh", "sftp"]) {
		writeFileSync(path.join(dir, name), `#!/bin/sh\nprintf '%s\\n' '${name}' "$@"\nexit 17\n`, { mode: 0o700 });
	}
	const invoke = (...args: string[]) => spawnSync("sh", [client, ...args], {
		env: { ...process.env, BUNIX_CODE: shareCode(), BUNIX_STDIN: "1", PATH: `${dir}:${process.env.PATH}` },
		encoding: "utf8", timeout: 5000,
	});
	const shell = invoke("pwd");
	assert.ifError(shell.error);
	assert.equal(shell.status, 17);
	const shellArgs = shell.stdout.trimEnd().split("\n");
	assert.equal(shellArgs[0], "ssh");
	assert.deepEqual(shellArgs.slice(-2), ["guest@bunix", "pwd"]);
	assert.ok(!shellArgs.includes("-b") && !shellArgs.includes("-R"));

	const run = invoke("--sftp", batch);
	assert.equal(run.error, undefined);
	assert.equal(run.status, 17);
	const [program, ...args] = run.stdout.trimEnd().split("\n");
	assert.equal(program, "sftp");
	const option = (name: string) => {
		const i = args.indexOf(name);
		assert.ok(i >= 0, `missing ${name}`);
		return args[i + 1]!;
	};
	const block = Number(option("-B")), requests = Number(option("-R"));
	assert.ok(Number.isSafeInteger(block) && block > 0);
	assert.ok(Number.isSafeInteger(requests) && requests > 0);
	assert.ok(block * requests <= 256 * 1024, "file data in flight must leave space for SSH and relay framing");
	assert.equal(option("-b"), batch);
	assert.ok(args.includes("StrictHostKeyChecking=yes"));
	assert.ok(args.includes("HostKeyAlias=bunix"));
	assert.equal(args.at(-1), "guest@bunix");
});

test("a file cut inside an SFTP reply resumes from the bytes on disk", (t) => {
	const server = ["/usr/lib/openssh/sftp-server", "/usr/libexec/sftp-server", "/usr/libexec/openssh/sftp-server"].find(existsSync);
	if (!server || !existsSync("/usr/bin/sftp")) return t.skip("needs the OpenSSH SFTP client and server");
	const dir = mkdtempSync(path.join(tmpdir(), "share-sftp-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const data = randomBytes(5 * 1024 * 1024 + 37);
	writeFileSync(path.join(dir, "source"), data);
	const batch = path.join(dir, "batch"), part = path.join(dir, "copy.part");
	const trace = path.join(dir, "received");
	// SFTP and the two files are real. The link cuts one reply, then counts bytes on retry.
	const link = path.join(dir, "link");
	writeFileSync(link, '#!/bin/sh\nexec python3 "$BRIDGE"\n', { mode: 0o700 });
	const bridge = path.join(import.meta.dirname, "sftp-link.py");
	writeFileSync(path.join(dir, "sftp"), '#!/bin/sh\nexec /usr/bin/sftp -S "$LINK" "$@"\n', { mode: 0o700 });
	const copy = (command: string, cut: string) => {
		writeFileSync(batch, `${command} source copy.part\n`);
		return spawnSync("sh", [client, "--sftp", batch], {
			cwd: dir, encoding: "utf8", timeout: 10_000,
			env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, BUNIX_CODE: shareCode(), BUNIX_STDIN: "1", SERVER: server, LINK: link, CUT: cut, TRACE: trace, BRIDGE: bridge },
		});
	};
	const interrupted = copy("get", "1500123");
	assert.equal(interrupted.error, undefined);
	assert.ok(interrupted.status !== null && interrupted.status !== 0);
	const prefix = readFileSync(part);
	assert.ok(prefix.length > 1024 * 1024 && prefix.length < 1500123);
	assert.ok(prefix.equals(data.subarray(0, prefix.length)));
	const resumed = copy("reget", "");
	assert.equal(resumed.status, 0, resumed.stderr);
	const digest = (b: Buffer) => createHash("sha256").update(b).digest("hex");
	assert.equal(digest(readFileSync(part)), digest(data));
	const wire = Number(readFileSync(trace, "ascii"));
	assert.ok(wire >= data.length - prefix.length && wire < data.length - prefix.length + 65536, "retry fetched the saved prefix again");
});
