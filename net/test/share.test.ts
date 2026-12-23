// SPDX-License-Identifier: 0BSD
// A login from "another PC" with everything real: bunix-share, podnet,
// podrelay, sshd and ssh.sh, on this machine. bunix-share runs as root and
// makes /run/bunix-share, so this runs only where somebody says so:
//   sh scripts/setup.sh podrelay podnet; . ./scripts/cloud-env.sh
//   SHARE_TEST=1 node --test net/test/share.test.ts
// Needs sudo with no password, sshd, perl and openssl.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { userInfo } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { podrelay, type Podrelay } from "./podrelay.ts";

const { PODRELAY, PODNET, SHARE_TEST } = process.env;
const skip = SHARE_TEST !== "1" ? "SHARE_TEST is not 1" : !PODRELAY || !PODNET ? "PODRELAY or PODNET is not set" : false;
const here = path.resolve(import.meta.dirname, ".."), RUN = "/run/bunix-share";
let relay: Podrelay, code = "";

interface Ran { code: number | null; out: Buffer; text: string }
/** Run it without a stop of this process: its server is here too. */
function run(command: string, args: string[], env: Record<string, string> = {}, input: Buffer | string = ""): Promise<Ran> {
	return new Promise((resolve) => {
		const child = spawn(command, args, { env: { PATH: process.env.PATH, HOME: relay.dir, ...env } }), out: Buffer[] = [], all: Buffer[] = [];
		const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
		child.stdout.on("data", (d: Buffer) => { out.push(d); all.push(d); });
		child.stderr.on("data", (d: Buffer) => all.push(d));
		child.stdin.on("error", () => {}).end(input);
		child.on("close", (status) => {
			clearTimeout(timer);
			resolve({ code: status, out: Buffer.concat(out), text: Buffer.concat(all).toString() });
		});
	});
}
const share = (...args: string[]) => run("sudo", ["-n", `PATH=${path.dirname(path.resolve(PODNET!))}:${process.env.PATH}`, `BUNIX_USER=${userInfo().username}`,
	`PODNET_RELAY=https://${relay.host}`, `SSL_CERT_FILE=${relay.ca}`, path.join(here, "guest/bunix-share"), ...args]);
/** ssh.sh, as a script on the other PC runs it. */
const other = (args: string[], input: Buffer | string = "", word = code) =>
	run("sh", [path.join(here, "share/ssh.sh"), ...args], { BUNIX_CODE: word, BUNIX_STDIN: "1", SSL_CERT_FILE: relay.ca }, input);
const left = () => readdirSync("/tmp").filter((n) => n.startsWith("bunix.")).length;
const other_ = (command: string) => other([command]);
const sum = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const processes = () => spawnSync("ps", ["-eo", "args"]).stdout.toString();

before(async () => {
	if (skip) return;
	assert.ok(!existsSync(RUN), `${RUN} is there: something is shared on this machine`);
	relay = await podrelay(PODRELAY!);
	const made = await share("ssh");
	assert.equal(made.code, 0, made.text);
	code = /^[A-Za-z0-9_-]{100,}$/m.exec(made.text)?.[0] ?? "";
	assert.ok(code, `no code in: ${made.text}`);
});
after(async () => {
	if (skip || !relay) return;
	await share("off");
	relay.stop();
});

test("a command, and bytes both ways, with no question", { skip }, async () => {
	const who = await other(["id -un"]);
	assert.deepEqual([who.code, who.text.trim()], [0, userInfo().username]);
	// Under the 1 MiB that the relay holds: more than that can be cut (net/README.md).
	const data = randomBytes(500_000), echo = await other(["cat"], data);
	assert.deepEqual([echo.code, sum(echo.out)], [0, sum(data)]);
	assert.equal((await other(["exit 7"])).code, 7);
});

test("no secret in a command line or in the status, and nothing stays on the other PC", { skip }, async () => {
	const before = left(), waits = other(["sleep 2"]);
	await new Promise((r) => setTimeout(r, 1500));
	const pair = JSON.parse((await run("sudo", ["-n", "cat", `${RUN}/ssh/pair`])).text) as { connect_token: string };
	const lines = processes(), status = await share("status");
	for (const secret of [code, pair.connect_token]) assert.ok(!lines.includes(secret) && !status.text.includes(secret));
	assert.match(status.text, new RegExp(`^ssh ${userInfo().username} until `));
	await waits;
	assert.equal(left(), before);
});

test("a cut code, a changed one, and another key are refused in plain words", { skip }, async () => {
	const at = 200, changed = code.slice(0, at) + (code[at] === "A" ? "B" : "A") + code.slice(at + 1);
	for (const word of [code.slice(0, -8), changed, "x"]) {
		const r = await other(["true"], "", word);
		assert.deepEqual([r.code, /complete code/.test(r.text)], [65, true], r.text);
	}
	// The server takes the one key of the code, and no password.
	const config = (await run("sudo", ["-n", "/usr/sbin/sshd", "-T", "-f", `${RUN}/ssh/config`])).text;
	for (const line of ["passwordauthentication no", "kbdinteractiveauthentication no", "permitrootlogin no", "authenticationmethods publickey", "listenaddress 127.0.0.1:1022"]) assert.ok(config.includes(line), line);
});

test("a code from a stranger cannot name a program or an option", { skip }, async () => {
	const b = Buffer.from(code, "base64url"), body = b.subarray(0, 114 + b[113]!);
	const made = (host: string, user: string) => {
		const field = (t: string) => Buffer.concat([Buffer.of(t.length), Buffer.from(t)]), all = Buffer.concat([body, field(host), field(user)]);
		return Buffer.concat([all, createHash("sha256").update(all).digest().subarray(0, 4)]).toString("base64url");
	};
	for (const [host, user] of [["-oProxyCommand=id", "user"], ["a.example;id", "user"], ["a.example", "-oProxyCommand=id"], ["a.example", "u$(id)"], ["a.example\nX", "user"]] as const) {
		const r = await other(["true"], "", made(host, user));
		assert.deepEqual([r.code, r.text.trim()], [65, "This code has wrong names."], `${host} ${user}`);
	}
});

test("a second start gives the same code, two at a time make one share, and a wrong pid is left alone", { skip }, async () => {
	const [a, b] = await Promise.all([share("ssh"), share("ssh")]);
	assert.ok(a.text.includes(code) && b.text.includes(code));
	// The number of the listener now belongs to another program: `off` must not touch it.
	const other = spawn("sleep", ["60"]), real = (await run("sudo", ["-n", "cat", `${RUN}/ssh/pid`])).text.trim();
	await run("sudo", ["-n", "sh", "-c", `echo ${other.pid} > ${RUN}/ssh/pid`]);
	await share("off");
	assert.equal(other.exitCode, null);
	assert.doesNotThrow(() => process.kill(other.pid!, 0));
	other.kill();
	await run("sudo", ["-n", "kill", real]);
	// Now two that both find nothing.
	const both = await Promise.all([share("ssh"), share("ssh")]), codes = both.map((r) => /^[A-Za-z0-9_-]{100,}$/m.exec(r.text)?.[0]);
	assert.equal(codes[0], codes[1]);
	code = codes[0]!;
	assert.equal((await other_("true")).code, 0);
});

test("a web page of this machine has a refusal while no server answers", { skip }, async () => {
	assert.equal((await share("web", "1")).code, 69);
	assert.equal((await share("web", "x")).code, 64);
	const server = http.createServer((_, r) => r.end("here")).listen(0, "127.0.0.1");
	await new Promise((r) => server.once("listening", r));
	assert.ok((server.address() as AddressInfo).port > 0);
	server.close();
});

test("a machine that comes back ends its share with no network, and Ctrl-C does not stop it half way", { skip }, async () => {
	const ending = spawn("sudo", ["-n", `PATH=${path.dirname(path.resolve(PODNET!))}:${process.env.PATH}`, "PODNET_RELAY=https://192.0.2.1", path.join(here, "guest/bunix-share"), "off", "--here"]);
	await new Promise((r) => setTimeout(r, 60));
	spawnSync("sudo", ["-n", "pkill", "-INT", "-P", String(ending.pid)]);
	const t = performance.now(), [status] = await new Promise<number[]>((r) => ending.on("close", (n) => r([n ?? -1])));
	assert.deepEqual([status, existsSync(RUN), performance.now() - t < 5000], [0, false, true]);
	assert.notEqual((await other_("true")).code, 0);
	code = /^[A-Za-z0-9_-]{100,}$/m.exec((await share("ssh")).text)![0];
	assert.equal((await other_("true")).code, 0);
});

test("off ends a login that runs, and the code is of no use", { skip }, async () => {
	const long = other(["sleep 50"]);
	await new Promise((r) => setTimeout(r, 1500));
	assert.match(processes(), /sshd.*bunix-share/);
	const off = await share("off");
	assert.deepEqual([off.code, off.text.trim()], [0, "Nothing is shared any more."]);
	assert.notEqual((await long).code, 0);
	assert.ok(!existsSync(RUN));
	assert.deepEqual(processes().split("\n").filter((l) => /^(\S*\/)?(sshd|podnet)\b.*bunix-s/.test(l)), []);
	const again = await other(["true"]);
	assert.notEqual(again.code, 0);
	assert.match(again.text, /has ended|not reachable/);
	assert.equal((await share("status")).code, 1);
	assert.ok(!readFileSync(path.join(here, "guest/bunix-share"), "utf8").includes(code));
});
