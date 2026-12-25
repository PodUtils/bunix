// SPDX-License-Identifier: 0BSD
// A 429 applies to each path at one origin. Workers share the deadline.
// A new worker can start during a pause. It reads the deadline before its first request.
import { CodedError } from "../../mem/src/codes.ts";

const CACHE = "bunix-retry-after";
// The browser can also check for a service worker update.
const MAX_HEADERS = 4;
const REPEATED_MS = 60_000;
const deadlines = new Map<string, number>();
const loaded = new Map<string, Promise<void>>();
const pending = new Map<string, Set<Promise<void>>>();

export const busyUntil = (origin: string): number => deadlines.get(origin) ?? 0;
function remember(origin: string, until: number): void {
	if (Number.isSafeInteger(until) && until > Math.max(Date.now() - REPEATED_MS, busyUntil(origin))) deadlines.set(origin, until);
}

const channel = typeof location !== "undefined" && typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(CACHE) : null;
if (channel) channel.onmessage = ({ data }) => {
	if (typeof data?.origin === "string") remember(data.origin, data.until);
};

export function retryAt(value: string | null, now = Date.now(), fallback = 10_000): number {
	if (value && /^\d+$/.test(value)) return Math.min(Number.MAX_SAFE_INTEGER, now + Number(value) * 1000);
	const date = value && /^[a-z]+[ ,]/i.test(value) ? Date.parse(value) : NaN;
	return Number.isFinite(date) ? date : now + fallback;
}

export class SiteBusy extends CodedError {
	readonly until: number;
	constructor(until: number) {
		super("content-offline", "the site asked for a pause");
		this.until = until;
	}
}

export async function waitUntil(until: number, signal?: AbortSignal | null): Promise<void> {
	signal?.throwIfAborted();
	const ms = until - Date.now();
	if (ms <= 0) return;
	await new Promise<void>((resolve, reject) => {
		const abort = () => { clearTimeout(timer); reject(signal!.reason); };
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", abort);
			resolve();
		}, Math.min(ms, 2 ** 31 - 1));
		signal?.addEventListener("abort", abort, { once: true });
	});
}

const key = (origin: string) => origin + "/.bunix-retry-after";

async function load(origin: string): Promise<void> {
	const hit = await caches.match(key(origin), { cacheName: CACHE });
	if (hit) remember(origin, Number(await hit.text()));
}

async function store(origin: string): Promise<void> {
	const write = async () => {
		const cache = await caches.open(CACHE), hit = await cache.match(key(origin));
		const kept = hit && Number(await hit.text());
		if (kept && kept >= busyUntil(origin)) return remember(origin, kept);
		await cache.put(key(origin), new Response(String(busyUntil(origin))));
	};
	// Two workers can get different deadlines. Keep the later one.
	if (navigator.locks) await navigator.locks.request(CACHE, write);
	else await write();
}

/** Limit requests waiting for headers. Release the slot before the caller reads the body. */
export async function atSite(url: URL, signal: AbortSignal, send: () => Promise<Response>): Promise<Response> {
	const { origin } = url;
	if (typeof caches !== "undefined") {
		if (!loaded.has(origin)) loaded.set(origin, load(origin).catch(() => {}));
		await loaded.get(origin);
	}
	let open = pending.get(origin);
	if (!open) pending.set(origin, open = new Set());
	let previous: number;
	for (;;) {
		signal.throwIfAborted();
		const now = Date.now(), until = busyUntil(origin);
		if (until > now) throw new SiteBusy(until);
		// After a pause, let one request check whether the site answers again.
		previous = until > now - REPEATED_MS ? until : 0;
		if (open.size < (previous ? 1 : MAX_HEADERS)) break;
		await Promise.race(open);
	}
	const { promise, resolve } = Promise.withResolvers<void>();
	open.add(promise);
	try {
		const r = await send();
		if (r.status !== 429) {
			if (previous && busyUntil(origin) === previous) deadlines.delete(origin);
			return r;
		}
		void r.body?.cancel().catch(() => {});
		const until = retryAt(r.headers.get("retry-after"), Date.now(), previous ? REPEATED_MS : 10_000);
		remember(origin, until);
		channel?.postMessage({ origin, until });
		if (until > Date.now() && typeof caches !== "undefined") await store(origin).catch(() => {});
		throw new SiteBusy(Math.max(until, busyUntil(origin)));
	} finally {
		open.delete(promise);
		resolve();
	}
}
