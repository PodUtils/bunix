// SPDX-License-Identifier: 0BSD
import { holds } from "../claim.ts";
import { isId, lockName } from "../machines.ts";
import { key } from "./data.ts";
import type { WindowHost } from "./host.ts";
import { target, VERSION, type Target } from "./protocol.ts";
import { LOCATE, OFFER, type Offer } from "./relay.ts";

export type Located = { t: "found"; port: MessagePort } | { t: "absent" | "busy" | "invalid" };

export function locate(worker: Pick<ServiceWorker, "postMessage">, wanted: Target, signal: AbortSignal): Promise<Located> {
	if (signal.aborted) return Promise.reject(signal.reason);
	return new Promise((resolve, reject) => {
		const c = new MessageChannel();
		const cleanup = () => {
			clearTimeout(timer);
			signal.removeEventListener("abort", abort);
			c.port1.close();
		};
		const abort = () => { cleanup(); reject(signal.reason); };
		const timer = setTimeout(() => { cleanup(); resolve({ t: "busy" }); }, 8000);
		c.port1.onmessage = (e) => {
			cleanup();
			if (e.data?.version === VERSION) {
				if (e.data.t === "found" && e.ports.length === 1) return resolve({ t: "found", port: e.ports[0]! });
				if (e.ports.length === 0 && ["absent", "busy", "invalid"].includes(e.data.t)) return resolve({ t: e.data.t });
			}
			for (const p of e.ports) p.close();
			resolve({ t: "invalid" });
		};
		c.port1.onmessageerror = () => { cleanup(); resolve({ t: "invalid" }); };
		signal.addEventListener("abort", abort, { once: true });
		try { worker.postMessage({ t: LOCATE, version: VERSION, target: wanted }, [c.port2]); }
		catch { c.port2.close(); cleanup(); resolve({ t: "busy" }); }
	});
}

export interface OwnerOptions {
	host(machine: string): WindowHost | null;
	service: ServiceWorkerContainer;
	base: URL;
	owns?(name: string): Promise<boolean>;
}

async function offer(o: OwnerOptions, m: Offer, closed: () => boolean): Promise<MessagePort | null> {
	if (m.version !== VERSION || !isId(m.machine) || !key(m.app) || !target(m.target)) return null;
	const host = o.host(m.machine), want = m.target;
	if (!host?.held || !await (o.owns ?? holds)(lockName(m.machine)) || closed() || !host.held) return null;
	if (want.t === "app" && want.app !== m.app) return null;
	const c = new MessageChannel();
	// The host answers a window that is gone. That must not look like a busy machine.
	host.accept(c.port1, want);
	return c.port2;
}

export function listenForViews(o: OwnerOptions): () => void {
	let closed = false;
	const message = (e: MessageEvent<Offer>) => {
		if (e.data?.t !== OFFER || e.source !== o.service.controller || !e.source || e.origin !== o.base.origin || e.ports.length !== 1) return;
		const reply = e.ports[0]!;
		void (async () => {
			let data: MessagePort | null = null;
			try {
				data = await offer(o, e.data, () => closed);
				if (data) reply.postMessage({ t: "found", version: VERSION }, [data]);
				else reply.postMessage({ t: "no", version: VERSION });
				data = null;
			} catch {
				data?.close();
			} finally { reply.close(); }
		})();
	};
	o.service.addEventListener("message", message);
	return () => {
		closed = true;
		o.service.removeEventListener("message", message);
	};
}
