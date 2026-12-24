// SPDX-License-Identifier: 0BSD
import { lockName } from "../machines.ts";
import { sameTarget, target, VERSION, type Target } from "./protocol.ts";
import { windowRoute } from "./routes.ts";

export const LOCATE = "bunix-window-locate", OFFER = "bunix-window-offer";

interface WindowClient {
	readonly id: string;
	readonly type: string;
	readonly url: string;
	postMessage(message: unknown, transfer: Transferable[]): void;
}

export interface RelayOptions {
	base: URL;
	/** Controlled windows in this service worker's registration. */
	windows(): Promise<readonly WindowClient[]>;
	/** The opaque client ID in the exclusive Web Lock entry. */
	holder(machine: string): Promise<string | null>;
	timeoutMs?: number;
}

export async function lockHolder(machine: string): Promise<string | null> {
	const locks = await navigator.locks.query();
	return locks.held?.find((l) => l.mode === "exclusive" && l.name === lockName(machine))?.clientId ?? null;
}

export interface Offer {
	t: typeof OFFER;
	version: number;
	machine: string;
	app: string;
	target: Target;
}

interface RelayEvent {
	data: unknown;
	source: { type?: string; url?: string } | null;
	ports: readonly MessagePort[];
}

function eligible(base: URL, client: WindowClient, machine: string): boolean {
	if (client.type !== "window") return false;
	const url = URL.parse(client.url);
	if (!url || url.origin !== base.origin) return false;
	if (url.pathname === base.pathname || url.pathname === new URL("index.html", base).pathname) return true;
	const route = windowRoute(base, client.url);
	return route?.file === "page" && route.machine === machine;
}

/** Only a page that holds the claim can return a data port. The worker forwards one response. */
function find(clients: readonly WindowClient[], offer: Offer, timeout: number): Promise<MessagePort | null> {
	return new Promise((resolve) => {
		const waiting = new Set<MessagePort>();
		let left = clients.length, settled = false;
		const finish = (result: MessagePort | null) => {
			if (settled) return result?.close();
			settled = true;
			clearTimeout(timer);
			for (const p of waiting) p.close();
			waiting.clear();
			resolve(result);
		};
		const timer = setTimeout(() => finish(null), timeout);
		if (!left) return finish(null);
		for (const client of clients) {
			const c = new MessageChannel();
			waiting.add(c.port1);
			const no = () => {
				if (!waiting.delete(c.port1)) return;
				c.port1.close();
				if (!--left) finish(null);
			};
			c.port1.onmessage = (e) => {
				if (e.data?.version === VERSION && e.data.t === "found" && e.ports.length === 1) finish(e.ports[0]!);
				else {
					for (const p of e.ports) p.close();
					no();
				}
			};
			c.port1.onmessageerror = no;
			try {
				client.postMessage(offer, [c.port2]);
			} catch {
				c.port2.close();
				no();
			}
		}
	});
}

/** Pass the returned promise to the service worker event's waitUntil(). */
export function relayRequest(o: RelayOptions, event: RelayEvent): Promise<void> | null {
	const m = event.data as { t?: string; version?: number; target?: unknown } | null;
	if (m?.t !== LOCATE) return null;
	if (event.ports.length !== 1) {
		for (const p of event.ports) p.close();
		return Promise.resolve();
	}
	const reply = event.ports[0]!;
	return (async () => {
		let port: MessagePort | null = null;
		try {
			const route = event.source?.type === "window" && event.source.url && windowRoute(o.base, event.source.url);
			if (!route || route.file !== "page" || m.version !== VERSION || !target(m.target) ||
				(m.target.t === "app" && m.target.app !== route.app) ||
				(route.target.t === "surface" && !sameTarget(route.target, m.target))) {
				reply.postMessage({ t: "invalid", version: VERSION });
				return;
			}
			const owner = await o.holder(route.machine);
			if (!owner) {
				reply.postMessage({ t: "absent", version: VERSION });
				return;
			}
			// A lock client ID need not be a service worker WindowClient ID.
			const clients = (await o.windows()).filter((c) => eligible(o.base, c, route.machine));
			port = await find(clients, { t: OFFER, version: VERSION, machine: route.machine, app: route.app, target: m.target }, o.timeoutMs ?? 3000);
			if (!port || owner !== await o.holder(route.machine)) {
				reply.postMessage({ t: "busy", version: VERSION });
				return;
			}
			reply.postMessage({ t: "found", version: VERSION }, [port]);
			port = null;
		} catch {
			try { reply.postMessage({ t: "busy", version: VERSION }); } catch { /* The viewer left. */ }
		} finally {
			port?.close();
			reply.close();
		}
	})();
}
