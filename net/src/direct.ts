// SPDX-License-Identifier: 0BSD
// Plain HTTP of the guest to known hosts goes out with the browser's own
// fetch(), over HTTPS, with no relay. Package tools check signatures or
// hashes themselves. The browser's HTTP cache answers a second download.
//
// A known name gets a stand-in address of 198.19.0.0/16, from a hash of the
// name (names.ts tells why). Port 80 of it is served here. When no source of the host answers, and for each other port,
// the connection goes to the inner backend.

import { Deadline, delay } from "./deadline.ts";
import { HEAD_MOST, headEnd, parseHead, type HttpRequest } from "./http.ts";
import { addressFor } from "./names.ts";
import { refused } from "./refuse.ts";
import { NetError } from "./transport.ts";
import type { Address, NetBackend, NetConnection, NetConnectionEvents } from "./unkernel.ts";

/** Host name to base URLs, best first. `http://HOST/x` becomes `BASE/x`. */
export type Sources = Readonly<Record<string, string | readonly string[]>>;

/**
 * Hosts that let each page read them (`Access-Control-Allow-Origin: *`,
 * examined 2026-12-23). The mirrors of Alpine, Debian and Ubuntu do not.
 */
export const OPEN_HOSTS: Sources = Object.fromEntries([
	"registry.npmjs.org", "pypi.org", "files.pythonhosted.org", "static.crates.io", "proxy.golang.org",
	"raw.githubusercontent.com", "cache.nixos.org", "conda.anaconda.org", "cdn.jsdelivr.net",
].map((host) => [host, `https://${host}`]));

export interface DirectOptions {
	/** More body bytes went to the guest. */
	changed?: () => void;
	log?: (line: string) => void;
	fetch?: typeof fetch;
}

export interface DirectStats {
	requests: number;
	bytes: number;
	/** Connections that went to the inner backend, as no source answered. */
	fallbacks: number;
}

const BASE = (198 << 24 | 19 << 16) >>> 0;
/** A source that failed is not asked for this long. */
const REST_MS = 60_000;
/** Requests of one connection that are fetched at the same time. */
const AHEAD = 4;
/** New tries of one body that stopped in the middle. */
const TRIES = 5;
/** Lists that change under one name: the browser must ask again. */
const LIST = /(^|\/)(InRelease|Release|Release\.gpg|APKINDEX[^/]*|Packages[^/]*|Sources[^/]*)$|^\/(simple|dists)\//;
/** Files that no server compresses again, so a byte offset is correct. */
const PACKED = /\.(apk|deb|udeb|gz|tgz|xz|zst|bz2|whl|crate|zip|jar|iso|img|conda)$/;

/**
 * Whether two answers are parts of one file. A strong ETag says so, or a
 * Last-Modified that was a minute old when the first answer came (RFC 9110,
 * section 8.8.2.2). Without one
 * of them nothing does.
 */
function sameFile({ response: a }: Got, b: Response): boolean {
	const tag = a.headers.get("etag"), other = b.headers.get("etag"), date = a.headers.get("last-modified");
	// An encoding moves each offset. A page sees neither header of most hosts.
	// Each file behind a redirect has tags of its own.
	if (a.url !== b.url) return false;
	if ([a, b].some((r) => !/^(identity)?$/.test(r.headers.get("content-encoding") ?? ""))) return false;
	if (tag && other && tag !== other) return false;
	// An opaque tag is one quoted value. Its content excludes quotes, spaces and controls.
	if (tag?.startsWith('"')) return other === tag && /^"[\x21\x23-\x7e\x80-\xff]*"$/.test(tag);
	const origin = a.headers.get("date");
	if (!origin || !date || b.headers.get("last-modified") !== date) return false;
	const at = new Date(origin), modified = new Date(date);
	return at.toUTCString() === origin && modified.toUTCString() === date && at.getTime() - modified.getTime() >= 60_000;
}

/** The size of a partial response whose visible byte positions fit the guest's request. */
function partialSize(range: string | null, response: Response): number | null {
	const asked = /^bytes=(\d+)-(\d*)$/.exec(range ?? "");
	const given = /^bytes (\d+)-(\d+)\/(\d+|\*)$/i.exec(response.headers.get("content-range") ?? "");
	if (!asked || !given || !/^(identity)?$/i.test(response.headers.get("content-encoding") ?? "")) return null;
	const first = Number(given[1]), last = Number(given[2]), size = last - first + 1;
	if (![first, last, size].every(Number.isSafeInteger) || size <= 0 || first !== Number(asked[1])) return null;
	if (asked[2] && last > Number(asked[2])) return null;
	if (given[3] !== "*" && (!Number.isSafeInteger(Number(given[3])) || last >= Number(given[3]))) return null;
	const length = response.headers.get("content-length");
	return length === null || (/^\d+$/.test(length) && Number(length) === size) ? size : null;
}

/** A package, whose length on the wire is its own: any other file can come compressed. */
const packed = (path: string): boolean => PACKED.test(path.split("?", 1)[0]!);

const text = new TextEncoder();
class Source {
	readonly base: string;
	#restUntil = 0;
	constructor(base: string) {
		this.base = base.replace(/\/+$/, "");
	}
	get rests(): boolean {
		return this.#restUntil > Date.now();
	}
	rest(): void {
		this.#restUntil = Date.now() + REST_MS;
	}
}

interface Host {
	name: string;
	ip: string;
	sources: Source[];
}

interface Got {
	response: Response;
	source: Source;
}

interface Job {
	request: HttpRequest;
	raw: Uint8Array;
	abort: AbortController;
	got?: Promise<Got | null>;
}

export function directFetch(inner: NetBackend, sources: Sources = OPEN_HOSTS, options: DirectOptions = {}): NetBackend & { readonly direct: DirectStats; wake(): void } {
	const doFetch = options.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
	const direct: DirectStats = { requests: 0, bytes: 0, fallbacks: 0 };
	/** Ends each connection that this module serves. */
	const open = new Map<() => void, Deadline>();
	let closed = false;
	const shut = () => new NetError("ECONNRESET", "the network is closed", "closed");
	const byName = new Map<string, Host>(), byIp = new Map<string, Host>();
	for (const [name, bases] of Object.entries(sources)) {
		const host = { name, ip: addressFor(name, BASE, (a) => byIp.has(a)), sources: [bases].flat().map((b) => new Source(b)) };
		byName.set(name, host);
		byIp.set(host.ip, host);
	}

	/** A connection through the inner backend to the real address of `name`. */
	function through(name: string, port: number, ev: NetConnectionEvents, first: Uint8Array[] = []): NetConnection {
		let conn: NetConnection | null = null, dead = false, paused = false, ended = false;
		const cut = () => stop(shut());
		const deadline = new Deadline(20_000, () => stop(new NetError("ETIMEDOUT", "the lookup did not finish")));
		const stop = (error?: Error) => {
			if (dead) return;
			dead = true;
			first.length = 0;
			deadline.clear();
			open.delete(cut);
			if (error) ev.onClose(error);
		};
		open.set(cut, deadline);
		deadline.touch();
		inner.lookup(name).then((addresses) => {
			if (dead) return;
			if (!addresses[0]) throw new NetError("ENOTFOUND", "no address for the destination");
			conn = inner.connect({ host: addresses[0], port }, ev);
			deadline.clear();
			open.delete(cut);
			if (paused) conn.pause();
			for (const bytes of first.splice(0)) conn.write(bytes);
			if (ended) conn.end();
		}).catch((error) => stop(error instanceof Error ? error : new NetError("EAGAIN", "the lookup failed")));
		return {
			write(bytes) {
				if (dead) return;
				if (conn) conn.write(bytes);
				else first.push(bytes);
			},
			end() { ended = true; conn?.end(); },
			destroy() { stop(); conn?.destroy(); },
			pause() { paused = true; conn?.pause(); },
			resume() { paused = false; conn?.resume(); },
			get buffered() { return conn?.buffered ?? first.reduce((n, b) => n + b.length, 0); },
		};
	}

	async function get(host: Host, job: Job): Promise<Got | null> {
		const { method, path, range } = job.request;
		for (const source of host.sources) {
			if (source.rests) continue;
			try {
				const response = await doFetch(source.base + path, {
					method, signal: job.abort.signal, credentials: "omit", referrerPolicy: "no-referrer",
					cache: LIST.test(path) ? "no-cache" : "default", ...(range && { headers: { range } }),
				});
				if (response.status < 500 && response.status !== 403 && response.status !== 429) return { response, source };
				void response.body?.cancel().catch(() => {});
				options.log?.(`[net] ${source.base}: status ${response.status}`);
			} catch (error) {
				if (job.abort.signal.aborted) return null;
				options.log?.(`[net] ${source.base}: ${(error as Error).name}`);
			}
			source.rest();
		}
		return null;
	}

	function serve(host: Host, ev: NetConnectionEvents): NetConnection {
		let input = new Uint8Array(0), spliced: NetConnection | null = null;
		let dead = false, running = false, guestEnded = false, last = false, answered = false, paused = false;
		let wake: (() => void) | null = null, current: Job | null = null;
		/** Bytes of the request that waits for its answer. */
		let asked = 0;
		const jobs: Job[] = [];
		queueMicrotask(() => { if (!dead) ev.onConnect(); });

		let reading: ReadableStreamDefaultReader<Uint8Array> | undefined;
		const idle = new Deadline(300_000, () => finish(new NetError("ECONNRESET", "the web connection stopped making progress")));
		const emit = (bytes: Uint8Array) => { if (!dead) { idle.touch(); ev.onData(bytes); } };
		const cut = () => finish(shut());
		open.set(cut, idle);
		idle.touch();
		const stop = () => {
			dead = true;
			open.delete(cut);
			idle.clear();
			for (const job of [current, ...jobs]) job?.abort.abort();
			void reading?.cancel().catch(() => {});
			jobs.length = asked = 0;
			input = new Uint8Array(0);
			current = null;
			wake?.();
		};
		const finish = (error: Error | null) => {
			if (dead) return;
			stop();
			if (!error) ev.onEnd();
			ev.onClose(error);
		};
		const splice = (from: Uint8Array[]) => {
			direct.fallbacks++;
			idle.clear();
			open.delete(cut);
			spliced = through(host.name, 80, ev, [...from, ...jobs.splice(0).map((j) => { j.abort.abort(); return j.raw; }), input]);
			if (paused) spliced.pause();
			if (guestEnded) spliced.end();
		};

		/** Cut the input into requests. A request that fetch() cannot do goes to the real host. */
		function read(): void {
			while (!last && !spliced && input.length) {
				const end = headEnd(input);
				if (end < 0 && input.length <= HEAD_MOST) return;
				const request = end < 0 ? null : parseHead(input.subarray(0, end));
				if (!request?.simple) {
					if (!answered && !running && !jobs.length) return splice([]);
					last = true; // After an answer: the client opens a new connection for it.
					return;
				}
				jobs.push({ request, raw: input.slice(0, end), abort: new AbortController() });
				input = input.slice(end);
				last = request.close;
			}
		}

		/** Fetch the next ones too, once an answer shows that they do not go to the real host again. */
		function ahead(): void {
			if (answered) for (const next of jobs.slice(0, AHEAD - 1)) next.got ??= get(host, next);
		}

		async function run(): Promise<void> {
			if (running) return;
			running = true;
			while (jobs.length && !dead && !spliced) {
				const job = (current = jobs.shift()!);
				asked = job.raw.length;
				job.got ??= get(host, job);
				ahead();
				const got = await job.got;
				asked = 0;
				if (dead) return;
				if (!got) {
					if (!answered) splice([job.raw]);
					else finish(null); // The client asks again on a new connection.
					return;
				}
				answered = true;
				ahead();
				direct.requests++;
				ev.onDrain();
				if (dead) return;
				const error = await answer(job, got);
				if (error) return finish(error);
			}
			running = false;
			current = null;
			if (!spliced && (last || guestEnded)) finish(null);
		}

		async function answer(job: Job, got: Got): Promise<Error | null> {
			const { request } = job, { response } = got, { status } = response;
			const length = response.headers.get("content-length");
			const size = status === 206 ? partialSize(request.range, response) : Number(length);
			if (size === null) {
				void response.body?.cancel().catch(() => {});
				got.source.rest();
				return new NetError("ECONNRESET", "the source did not confirm the requested byte range");
			}
			const empty = request.method === "HEAD" || status === 204 || status === 304;
			// A page does not see Content-Encoding of another site, and the length
			// can be that of the compressed body. Chunks need no length.
			const chunked = !empty && request.one;
			const close = request.close || (!empty && !request.one);
			let head = `HTTP/1.1 ${status} ${response.statusText || "Answer"}\r\n`;
			for (const h of ["Content-Type", "Last-Modified", "ETag", "Accept-Ranges"]) {
				const v = response.headers.get(h);
				if (v) head += `${h}: ${v}\r\n`;
			}
			if (status === 206) head += `Content-Range: ${response.headers.get("content-range")}\r\n`;
			if (empty && length && status !== 204 && packed(request.path)) head += `Content-Length: ${length}\r\n`;
			if (chunked) head += "Transfer-Encoding: chunked\r\n";
			emit(text.encode(`${head}Connection: ${close ? "close" : "keep-alive"}\r\n\r\n`));
			if (empty) return null;
			const error = await body(job, got, chunked, size);
			if (error) return error;
			if (chunked) emit(text.encode("0\r\n\r\n"));
			if (close) last = true;
			return null;
		}

		/** Copy the body. A body that stops in the middle goes on from its offset. */
		async function body(job: Job, got: Got, chunked: boolean, total: number): Promise<Error | null> {
			const { request } = job;
			let { response } = got, done = 0;
			for (let tries = 0; ; tries++) {
				const reader = reading = response.body?.getReader();
				try {
					while (reader) {
						while (paused && !dead) await new Promise<void>((r) => { wake = r; });
						if (dead) return null;
						const part = await reader.read();
						if (dead || part.done) break;
						const { value } = part;
						if (!value.length) continue;
						if (response.status === 206 && value.length > total - done) {
							got.source.rest();
							return new NetError("ECONNRESET", "the body exceeds its byte range");
						}
						done += value.length;
						direct.bytes += value.length;
						options.changed?.();
						if (chunked) emit(text.encode(`${value.length.toString(16)}\r\n`));
						emit(value);
						if (chunked) emit(text.encode("\r\n"));
					}
					if (dead || done === total) return null;
					if (response.status !== 206 && (!total || !got.response.ok || !packed(request.path))) return null;
					// It is short, or the browser decoded it. The real host gives the bytes as they are.
					got.source.rest();
					options.log?.(`[net] ${got.source.base}: a body of ${done} bytes, not ${total}`);
					return new NetError("ECONNRESET", "the body has another length");
				} catch (error) {
					if (dead) return null;
					// A stream can fail with no error at all, and null means that all is well.
					const broken = error instanceof Error ? error : new NetError("ECONNRESET", "the body stopped");
					const can = total > done && !request.range && packed(request.path) && tries < TRIES;
					options.log?.(`[net] ${got.source.base}: a body stopped at ${done} bytes${can ? ", goes on" : ""}`);
					if (!can) return broken;
					const next = await again(job, got, done, total);
					if (!next) return dead ? null : broken;
					response = next;
				} finally {
					reading = undefined;
					reader?.releaseLock();
				}
			}
		}

		async function again(job: Job, first: Got, from: number, total: number): Promise<Response | null> {
			for (let wait = 500; !dead && wait <= 16_000; wait *= 2) {
				await delay(wait, job.abort.signal);
				if (dead) return null;
				try {
					// The last address behind a redirect: a new redirect could lead to another file.
					const r = await doFetch(first.response.url || first.source.base + job.request.path, { signal: job.abort.signal, credentials: "omit", headers: { range: `bytes=${from}-` } });
					const at = r.headers.get("content-range");
					if (r.status === 206 && at === `bytes ${from}-${total - 1}/${total}` && Number(r.headers.get("content-length")) === total - from && sameFile(first, r)) return r;
					void r.body?.cancel().catch(() => {});
					return null;
				} catch { /* The network is still away. */ }
			}
			return null;
		}

		return {
			write(bytes) {
				if (spliced) return spliced.write(bytes);
				// Until the first answer all bytes can still go to the real host, also those behind the last request that this serves.
				if (dead || (last && answered)) return;
				idle.touch();
				const joined = new Uint8Array(input.length + bytes.length);
				joined.set(input);
				joined.set(bytes, input.length);
				input = joined;
				read();
				if (running) ahead();
				else if (jobs.length || last) void run();
			},
			end() {
				guestEnded = true;
				if (spliced) spliced.end();
				else if (!running && !dead) void run();
			},
			destroy() {
				if (spliced) spliced.destroy();
				else if (!dead) stop();
				dead = true;
			},
			pause() {
				paused = true;
				spliced?.pause();
			},
			resume() {
				paused = false;
				spliced?.resume();
				wake?.();
				wake = null;
			},
			get buffered() { return spliced?.buffered ?? jobs.reduce((n, j) => n + j.raw.length, input.length + asked); },
		};
	}

	/** An address of this module, of now or of an earlier page. */
	const ours = (host: string) => host.startsWith("198.19.");
	const unknown = (host: string) => new NetError("ECONNREFUSED", `${host} is not known; look the name up again`, "old-address");
	const innerUdp = inner.udp?.bind(inner), innerPing = inner.ping?.bind(inner);
	return {
		direct,
		wake() { for (const deadline of open.values()) deadline.check(); },
		lookup(name) {
			if (closed) return Promise.reject(shut());
			const host = byName.get(name.toLowerCase().replace(/\.$/, ""));
			return host ? Promise.resolve([host.ip]) : inner.lookup(name);
		},
		connect(addr, ev) {
			if (closed) return refused(ev, shut());
			const host = byIp.get(addr.host);
			if (!host && ours(addr.host)) return refused(ev, unknown(addr.host));
			if (!host) return inner.connect(addr, ev);
			return addr.port === 80 && host.sources.some((s) => !s.rests) ? serve(host, ev) : through(host.name, addr.port, ev);
		},
		...(innerUdp && {
			udp(addr: Address, ev: Parameters<NonNullable<NetBackend["udp"]>>[1]) {
				if (!closed && !ours(addr.host)) return innerUdp(addr, ev);
				const refusal = refused(ev, closed ? shut() : byIp.has(addr.host) ? new NetError("ECONNREFUSED", "no UDP to this host", "no-udp") : unknown(addr.host));
				return { send() {}, close: () => refusal.destroy() };
			},
		}),
		...(innerPing && { ping: (host: string, ms: number) => ours(host) ? Promise.resolve(byIp.has(host)) : innerPing(host, ms) }),
		close() {
			if (closed) return;
			closed = true;
			for (const cut of open.keys()) cut();
			inner.close?.();
		},
	};
}
