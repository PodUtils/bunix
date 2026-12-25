// SPDX-License-Identifier: 0BSD
// A network worker for the test: each TCP connection gets a numbered line
// every 20 ms (port 78: every 1500 ms, port 79: every 510 ms), and the sum of what the guest sends is kept per connection.
// The connection's state is only here, so the test sees if it survives.
import { NetStack, type NetBackend } from "unkernel-sdk/core/net.ts";
import { HostLink } from "../src/netlink.ts";
import type { ToNet } from "../src/net-worker.ts";

const enc = new TextEncoder(), dec = new TextDecoder();
let opened = 0;

const backend: NetBackend = {
	lookup: async () => ["10.9.9.9"],
	connect(addr, ev) {
		opened++;
		let n = 0, sum = 0, got = "", paused = false, dead = false;
		const t = setInterval(() => {
			if (!paused) ev.onData(enc.encode(`${opened} ${++n} ${sum}\n`));
		}, addr.port === 78 ? 1500 : addr.port === 79 ? 510 : 20);
		queueMicrotask(() => ev.onConnect());
		return {
			write(d) {
				got += dec.decode(d, { stream: true });
				const lines = got.split("\n");
				got = lines.pop()!;
				for (const l of lines) sum += Number(l);
				ev.onDrain();
			},
			end() {
				clearInterval(t);
				if (!dead) ev.onClose(null);
				dead = true;
			},
			destroy() {
				dead = true;
				clearInterval(t);
			},
			pause: () => void (paused = true),
			resume: () => void (paused = false),
			buffered: 0,
		};
	},
};

let link: HostLink | null = null;
(globalThis as unknown as { onmessage: (e: MessageEvent<ToNet>) => void }).onmessage = ({ data: m }) => {
	if (m.t === "open") link = new HostLink(new NetStack({ backend, mac: m.mac }) as never);
	else link!.connect(m.port);
};
