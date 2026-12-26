// SPDX-License-Identifier: 0BSD
import { build } from "esbuild";
import { NetStack } from "unkernel";
import { runInNewContext } from "node:vm";
import { fileURLToPath } from "node:url";
import { GuestLink } from "../../mem/src/netlink.ts";
import type { NetBackend, NetConnectionEvents } from "../src/unkernel.ts";

const worker = await build({
	entryPoints: [fileURLToPath(new URL("../../app/src/net-worker.ts", import.meta.url))],
	bundle: true, write: false, format: "iife", platform: "browser",
	plugins: [{
		name: "memory-relay", setup(b) {
			b.onResolve({ filter: /^unkernel-sdk\// }, a => ({ path: a.path, namespace: "sdk" }));
			b.onLoad({ filter: /.*/, namespace: "sdk" }, () => ({
				contents: "export const { NetStack, wispBackend } = globalThis;",
			}));
		},
	}],
});

type Report = { relay: string; sent: number; open: number };

export function routeWorker(relay?: (server: string) => NetBackend, stack = NetStack, fetch?: typeof globalThis.fetch, forward = false) {
	const connections: { server: string; received: string[] }[] = [];
	const pending: NetConnectionEvents[] = [];
	const reports: Report[] = [];
	let card: NetBackend;
	class ObservedCard extends stack {
		constructor(options: ConstructorParameters<typeof NetStack>[0]) {
			super(options);
			card = options.backend;
		}
	}
	const ports: MessagePort[] = [];
	const timers = new Set<ReturnType<typeof setInterval>>();
	const scope = {
		onmessage: (_event: { data: object }) => {},
		NetStack: ObservedCard, Date, setTimeout, clearTimeout, URL, TextEncoder, TextDecoder, AbortController,
		AbortSignal, btoa, fetch, performance, queueMicrotask, Uint8Array, ArrayBuffer, DataView,
		...(forward && { WebSocketStream: class { constructor() { throw new Error("unexpected forward connection"); } } }),
		clearInterval(timer: ReturnType<typeof setInterval>) { clearInterval(timer); timers.delete(timer); },
		setInterval(fn: () => void, ms: number) {
			const timer = setInterval(fn, ms);
			timers.add(timer);
			return timer;
		},
		postMessage(m: Report) { reports.push(m); },
		wispBackend(servers: string[]): NetBackend {
			if (relay) return relay(servers[0]!);
			const record = () => {
				const connection = { server: servers[0]!, received: [] as string[] };
				connections.push(connection);
				return (bytes: Uint8Array) => connection.received.push(Buffer.from(bytes).toString());
			};
			return {
				lookup: async () => [],
				connect(_addr, events) {
					pending.push(events);
					return { write: record(), buffered: 0, destroy() {}, end() {}, pause() {}, resume() {} };
				},
				udp() { return { send: record(), close() {} }; },
			};
		},
	};
	runInNewContext(worker.outputFiles[0]!.text, scope);
	const order = (data: object) => scope.onmessage({ data });
	const route = (server: string | null, file: string | null = null) => order({ t: "road", file, mirrors: {}, relay: server ? [server] : [] });
	const open = () => order({ t: "open", mac: "52:54:00:12:34:56" });
	const attach = () => {
		const { port1, port2 } = new MessageChannel();
		ports.push(port1, port2);
		order({ t: "guest", port: port1 });
		return { guest: new GuestLink(port2, Uint8Array.of(82, 84, 0, 18, 52, 86)), port: port2 };
	};
	return {
		route, open, attach, reports, pending, connections, wake: () => order({ t: "wake" }),
		get card() { return card; },
		received(server: string) { return connections.filter(c => c.server === server).flatMap(c => c.received); },
		close() {
			order({ t: "road", file: null, mirrors: {}, relay: [] });
			open();
			for (const port of ports) port.close();
			for (const timer of timers) clearInterval(timer);
		},
	};
}

// One Ethernet frame, one UDP datagram, one marker at the receiving relay.
export function frame(marker: string) {
	const bytes = Buffer.from(marker);
	const frame = new Uint8Array(42 + bytes.length);
	const view = new DataView(frame.buffer);
	frame.set([82, 85, 10, 0, 2, 2, 82, 84, 0, 18, 52, 86]);
	view.setUint16(12, 0x0800);
	frame[14] = 0x45;
	view.setUint16(16, frame.length - 14);
	frame[22] = 64;
	frame[23] = 17;
	view.setUint32(26, 0x0a00020f);
	view.setUint32(30, 0xc0000201);
	let sum = 0;
	for (let i = 14; i < 34; i += 2) sum += view.getUint16(i);
	view.setUint16(24, ~((sum & 65535) + (sum >>> 16)) & 65535);
	view.setUint16(34, 49152);
	view.setUint16(36, 4242);
	view.setUint16(38, bytes.length + 8);
	frame.set(bytes, 42);
	return frame;
}

export const first = "wss://first.invalid/", next = "wss://next.invalid/";
