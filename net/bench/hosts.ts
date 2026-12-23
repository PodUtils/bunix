// SPDX-License-Identifier: 0BSD
// The servers of the bench: a target and a Wisp server.
//   node hosts.ts target PORT    HTTP /bytes/N; PORT+1 echo; PORT+2 answers after the end of its input; PORT+3 UDP echo
//   node hosts.ts wisp PORT      wisp-js, the server that unkernel names for tests
//   node hosts.ts pipe PORT HOST  to port 443 of HOST: a way that a test can stop or kill
//   node hosts.ts whole PORT     wisp-js with another socket class to the target: its own
//                                one drops the bytes in its queue when the target ends

import dgram from "node:dgram";
import { once } from "node:events";
import http from "node:http";
import net from "node:net";
// @ts-expect-error: the package has no types.
import { logging, server as wisp } from "@mercuryworkshop/wisp-js/server";

const block = Buffer.alloc(256 * 1024, "0123456789abcdef");

function target(port: number): void {
	let sent = 0;
	http.createServer((request, response) => {
		if (request.url === "/sent") return void response.end(String(sent));
		let left = Number(/^\/bytes\/(\d+)/.exec(request.url ?? "")?.[1] ?? 0);
		response.writeHead(200, { "content-length": left, "content-type": "application/octet-stream" }).on("error", () => {});
		const more = () => {
			while (left > 0) {
				const part = block.subarray(0, left);
				left -= part.length;
				sent += part.length;
				if (!response.write(part)) return void response.once("drain", more);
			}
			response.end();
		};
		more();
	}).listen(port);
	net.createServer((s) => { s.on("error", () => {}).setNoDelay().pipe(s); }).listen(port + 1);
	net.createServer({ allowHalfOpen: true }, (s) => {
		let bytes = 0;
		s.on("error", () => {}).on("data", (d) => { bytes += d.length; }).on("end", () => s.end(`got ${bytes} bytes\n`));
	}).listen(port + 2);
	const udp = dgram.createSocket("udp4");
	udp.on("message", (bytes, from) => udp.send(bytes, from.port, from.address)).bind(port + 3);
}

/** The socket interface of wisp-js, with each byte in front of the end. */
class WholeSocket {
	readonly hostname: string;
	readonly port: number;
	#socket!: net.Socket;
	#bytes!: AsyncIterator<Buffer>;

	constructor(hostname: string, port: number) {
		this.hostname = hostname;
		this.port = port;
	}
	async connect(ip?: string): Promise<void> {
		this.#socket = net.connect({ host: ip ?? this.hostname, port: this.port, noDelay: true });
		await once(this.#socket, "connect");
		this.#socket.on("error", () => {});
		this.#bytes = this.#socket[Symbol.asyncIterator]();
	}
	async recv(): Promise<Buffer | null> {
		const next = await this.#bytes.next().catch(() => null);
		return next && !next.done ? next.value : null;
	}
	send(data: Uint8Array): Promise<void> {
		return new Promise((resolve) => { this.#socket.write(data, () => resolve()); });
	}
	async close(): Promise<void> { this.#socket?.end(() => this.#socket.destroy()); }
	pause(): void {}
	resume(): void {}
}

function relay(port: number, more: object): void {
	logging.set_level(logging.ERROR);
	Object.assign(wisp.options, { allow_loopback_ips: true, allow_private_ips: true });
	http.createServer().on("upgrade", (q, s, head) => wisp.routeRequest(q, s, head, { ...more })).listen(port);
}

// The run holds the other end of the input, and its end stops the server too.
process.stdin.resume().on("end", () => process.exit(0));
const [, , what, port, host = ""] = process.argv;
if (what === "target") target(Number(port));
else if (what === "wisp") relay(Number(port), {});
else if (what === "pipe") {
	net.createServer((near) => {
		const far = net.connect(443, host);
		near.on("error", () => far.destroy()).pipe(far);
		far.on("error", () => near.destroy()).pipe(near);
	}).listen(Number(port), "127.0.0.1");
} else if (what === "whole") relay(Number(port), { TCPSocket: WholeSocket });
else process.exit(64);
