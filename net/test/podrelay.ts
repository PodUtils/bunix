// SPDX-License-Identifier: 0BSD
// podrelay of the pinned podcrates release, on this machine, with a
// certificate that only the test trusts.

import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

const LOCAL = "127.0.0.1";

export interface Podrelay {
	/** `localhost:PORT`. */
	host: string;
	/** The certificate, for a client that is told whom to trust. */
	ca: string;
	/** A private directory that goes with the relay. */
	dir: string;
	get(at: string, method?: "GET" | "POST"): Promise<Response>;
	stop(): void;
}

export async function freePort(): Promise<number> {
	const server = net.createServer().listen(0, LOCAL);
	await once(server, "listening");
	const { port } = server.address() as net.AddressInfo;
	server.close();
	return port;
}

export async function podrelay(binary: string): Promise<Podrelay> {
	const dir = mkdtempSync(path.join(tmpdir(), "bunix-relay-")), file = (name: string) => path.join(dir, name);
	// A CA, and a certificate of the relay below it: a strict client takes no CA as a server.
	const openssl = (...args: string[]) => execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "2", ...args], { stdio: "ignore" });
	openssl("-subj", "/CN=bunix test", "-keyout", file("ca.key"), "-out", file("ca.pem"));
	openssl("-subj", "/CN=relay.example.org", "-addext", "subjectAltName=DNS:relay.example.org,DNS:localhost", "-addext", "basicConstraints=critical,CA:FALSE",
		"-CA", file("ca.pem"), "-CAkey", file("ca.key"), "-keyout", file("key.pem"), "-out", file("cert.pem"));
	writeFileSync(file("secret"), `${randomBytes(32).toString("hex")}\n`, { mode: 0o600 });
	const port = await freePort(), host = `localhost:${port}`;
	const child = spawn(path.resolve(binary), ["serve", "--name", "relay.example.org", "--cert", file("cert.pem"), "--key", file("key.pem"), "--forward-secret", file("secret"),
		"--https", `${LOCAL}:${port}`, "--http", "off", "--stun", "off", "--qad", "off", "--no-cover", "--allow-private"], { stdio: ["ignore", "ignore", "pipe"], env: { PATH: process.env.PATH, HOME: dir } });
	let said = "";
	child.stderr.on("data", (d) => { said += d; });
	const relay: Podrelay = {
		host, dir, ca: file("ca.pem"),
		get: (at, method = "GET") => fetch(`https://${host}${at}`, method === "POST" ? { method, body: "{}" } : {}),
		stop() {
			child.kill();
			rmSync(dir, { recursive: true, force: true });
		},
	};
	// The certificate is of this run and of nobody's trust.
	process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
	for (let n = 0; ; n++) {
		if (await relay.get("/health").then((r) => r.ok, () => false)) return relay;
		if (n === 100 || child.exitCode !== null) {
			relay.stop();
			throw new Error(`podrelay does not start: ${said}`);
		}
		await new Promise((r) => setTimeout(r, 50));
	}
}
