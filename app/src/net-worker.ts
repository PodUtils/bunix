// SPDX-License-Identifier: 0BSD
// The worker with the host side of the guest's network (net/). It lives as
// long as the page, so connections go on when the kernel's worker is
// replaced.
//
// Without a relay a page has no raw connections. Then these ways are open:
// names over HTTPS, and plain HTTP to hosts that let each page read them.
// Every other connection gets the answer "no route to host" at once.

import { wispBackend } from "unkernel-sdk/core/net-wisp.ts";
import { NetStack } from "unkernel-sdk/core/net.ts";
import { HostLink } from "../../mem/src/netlink.ts";
import type { ToNet } from "../../mem/src/net-worker.ts";
import { directFetch, doh, guestNet, OPEN_HOSTS, wisp, type GuestNet, type Transport } from "../../net/src/index.ts";
import { noRelay, type Refused } from "./no-relay.ts";

/** Beside ToNet of mem/: the page sets the way out, before the start and at each change. */
export type NetOrder = ToNet | { t: "road"; relay: string[]; mirrors: Record<string, string | string[]> };

/** Sent when it changes, at most two times a second. */
export interface NetReport {
	t: "net";
	/** `none`: no relay is set. `idle`: it is not connected, because nothing needs it. */
	relay: "none" | "idle" | "connecting" | "up" | "down";
	open: number;
	received: number;
	sent: number;
	/** The last connection that needs a relay, and how many there were. */
	refused: Refused | null;
	/** DNS over HTTPS worked at its last use; null: it was not used yet. */
	names: boolean | null;
}

const scope = globalThis as unknown as { postMessage(m: NetReport): void; onmessage: (e: MessageEvent<NetOrder>) => void };
const MTU = 9000;

let mac = "52:54:00:12:34:56";
let link: HostLink | null = null, net: GuestNet | null = null, way: Transport | null = null;
let direct: { direct: { bytes: number } } | null = null;
let refused: Refused | null = null, names: boolean | null = null, hasRelay = false;
let received = 0, sent = 0, last = "";

const lookup = doh();
const resolve: Transport["resolve"] = async (name, family) => {
	try {
		const a = await lookup(name, family);
		names = true;
		return a;
	} catch (e) {
		names = (e as { code?: string }).code === "ENOTFOUND";
		throw e;
	}
};

function road(relay: string[], mirrors: Record<string, string | string[]>): void {
	// The counters of the last road stay in the sums.
	const s = net?.stats();
	received += (s?.received ?? 0) + (direct?.direct.bytes ?? 0);
	sent += s?.sent ?? 0;
	hasRelay = relay.length > 0;
	refused = null;
	way = hasRelay ? wisp({ client: (servers) => wispBackend(servers as string | string[]), servers: relay, resolve }) : noRelay(resolve, (r) => (refused = r));
	// Without a relay each connection must fail with its true reason, so none is reported as open too early.
	net = guestNet(way, hasRelay ? {} : { eagerPorts: [] });
	const backend = directFetch(net, { ...OPEN_HOSTS, ...mirrors });
	direct = backend;
	const card = new NetStack({ backend: backend as never, mac, mtu: MTU }) as never;
	if (link) link.swap(card);
	else link = new HostLink(card);
}

function report(): void {
	if (!net || !way) return;
	const s = net.stats(), state = way.link.state;
	const m: NetReport = {
		t: "net", relay: !hasRelay ? "none" : state === "closed" ? "down" : state, open: s.open,
		received: received + s.received + (direct?.direct.bytes ?? 0), sent: sent + s.sent, refused, names,
	};
	const text = JSON.stringify(m);
	if (text !== last) scope.postMessage(m);
	last = text;
}
setInterval(report, 500);

let first: Extract<NetOrder, { t: "road" }> = { t: "road", relay: [], mirrors: {} };
scope.onmessage = ({ data: m }) => {
	if (m.t === "road") {
		first = m;
		if (link) road(m.relay, m.mirrors);
	} else if (m.t === "open") {
		mac = m.mac;
		if (!link) road(first.relay, first.mirrors);
	} else link!.connect(m.port);
};
