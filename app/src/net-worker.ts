// SPDX-License-Identifier: 0BSD
// The worker with the host side of the guest's network (net/). It lives as
// long as the page, so connections go on when the kernel's worker is
// replaced.
//
// The ways out, in this order: plain HTTP to hosts that let each page read
// them, a relay that the user named, and the relays of the site. Names come
// over HTTPS. Without any relay, each other connection fails at once.

import { wispBackend } from "unkernel-sdk/core/net-wisp.ts";
import { NetStack } from "unkernel-sdk/core/net.ts";
import { HostLink } from "../../mem/src/netlink.ts";
import type { ToNet } from "../../mem/src/net-worker.ts";
import { canForward, directFetch, doh, forward, guestNet, NetError, OPEN_HOSTS, relayTokens, uplinks, wisp, type GuestNet, type Transport, type Uplink, type UplinkState } from "../../net/src/index.ts";
import { noRelay, type Refused } from "./no-relay.ts";

/** Beside ToNet of mem/: the page sets the way out, for the next start of Linux. */
export type NetOrder = ToNet | Road | { t: "wake" };
export interface Road {
	t: "road";
	/** Wisp servers that the user or the owner of the site named. */
	relay: string[];
	/** The site supplied the Wisp addresses for this start. */
	siteWisp: boolean;
	/** The address of the file with the relays of the site and a token (net/, RelayFile). */
	file: string | null;
	mirrors: Record<string, string | string[]>;
}

/** The active relay source for the status in Internet settings. */
export interface Way {
	name: "own" | "site-wisp" | "site";
	state: UplinkState["state"];
}

/** The initial state at each start. Traffic updates are grouped for half a second. */
export interface NetReport {
	t: "net";
	/** `none`: no relay has returned data yet. `down`: no relay answers now. */
	relay: "none" | "on" | "down";
	/** Each relay. The page has the sentences (words.ts). */
	ways: Way[];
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

let mac = "52:54:00:12:34:56", peer: MessagePort | null = null;
let link: HostLink | null = null, net: GuestNet | null = null, state: (() => UplinkState[]) | null = null;
let direct: ReturnType<typeof directFetch> | null = null, wake: (() => void) | undefined;
let refused: Refused | null = null, names: boolean | null = null;
let received = 0, sent = 0, last = "";

let cardLifetime: AbortController | undefined;
let pending = false;

function changed(): void {
	if (pending) return;
	pending = true;
	setTimeout(() => { pending = false; report(); }, 500);
}

function resolver(signal: AbortSignal): Transport["resolve"] {
	const lookup = doh({ signal });
	return async (name, family) => {
		let works = true;
		try {
			return await lookup(name, family);
		} catch (e) {
			works = (e as { code?: string }).code === "ENOTFOUND";
			throw e;
		} finally {
			if (!signal.aborted && names !== works) { names = works; changed(); }
		}
	};
}

/** The relays that this browser can use. */
function relays({ relay, file, siteWisp }: Road, resolve: Transport["resolve"], signal: AbortSignal): Uplink[] {
	const list: Uplink[] = [];
	if (relay.length) list.push({ name: siteWisp ? "site-wisp" : "own", transport: wisp({ client: (servers) => wispBackend(servers as string | string[]), servers: relay, resolve }) });
	if (file && canForward()) {
		const { hosts, token } = relayTokens(file, { signal });
		// The page supplies this file only when the site settings apply.
		list.push({ name: "site", tier: 1, transport: forward({ hosts, token, resolve }) });
	}
	return list;
}

function openRoad(r: Road): void {
	// The counters of the last road stay in the sums.
	const s = net?.stats();
	received += (s?.received ?? 0) + (direct?.direct.bytes ?? 0);
	sent += s?.sent ?? 0;
	cardLifetime?.abort(new NetError("ECONNRESET", "the network is closed", "closed"));
	cardLifetime = new AbortController();
	const resolve = resolver(cardLifetime.signal);
	// NetStack.close() leaves its backend usable. End it while the old card can still send resets.
	direct?.close?.();
	peer?.close();
	peer = null;
	link?.card.close?.();
	names = refused = null;
	const list = relays(r, resolve, cardLifetime.signal), all = list.length ? uplinks(list) : null;
	state = all && all.state;
	if (all) all.onState = changed;
	// Without a relay each connection must fail with its true reason.
	net = guestNet(all ?? noRelay(resolve, (x) => { refused = x; changed(); }), { changed, ...(!all && { eagerPorts: [] }) });
	const backend = directFetch(net, { ...OPEN_HOSTS, ...r.mirrors }, { changed });
	direct = backend;
	wake = () => net?.wake();
	const card = new NetStack({ backend: backend as never, mac, mtu: MTU }) as never;
	link = new HostLink(card);
	// The page clears its last report when Linux starts.
	last = "";
	report();
}

function report(): void {
	if (!net) return;
	const s = net.stats(), ways = state?.() ?? [];
	const confirmed = ways.some(w => w.state === "works" || w.state === "slow");
	const down = ways.length > 0 && ways.every(w => w.state === "fails");
	const m: NetReport = {
		t: "net", relay: confirmed ? "on" : down ? "down" : "none", ways: ways.map(({ name, state }) => ({ name, state }) as Way), open: s.open,
		received: received + s.received + (direct?.direct.bytes ?? 0), sent: sent + s.sent, refused, names,
	};
	const text = JSON.stringify(m);
	if (text !== last) scope.postMessage(m);
	last = text;
}

let nextRoad: Road = { t: "road", relay: [], siteWisp: false, file: null, mirrors: {} };
scope.onmessage = ({ data: m }) => {
	if (m.t === "road") {
		// The active guest keeps its card through a save, wake or settings edit.
		nextRoad = m;
	} else if (m.t === "open") {
		mac = m.mac;
		openRoad(nextRoad);
	} else if (m.t === "wake") {
		wake?.();
		// Background timers can run late after sleep. Send the current state now.
		report();
	} else {
		peer?.close();
		peer = m.port;
		link!.connect(peer);
		wake?.();
	}
};
