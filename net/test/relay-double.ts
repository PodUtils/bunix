// SPDX-License-Identifier: 0BSD
// A relay in memory behind a WebSocketStream double.
import { ticks } from "./memory.ts";

/** One socket at the relay. */
export class Socket {
	static all: Socket[] = [];
	/** Hosts that are away, targets that no relay reaches, and the one good token. */
	static away = new Set<string>();
	static dead = new Set<string>();
	static good = "t1";
	static pending = 0;
	/** Relays that never answer a new socket. */
	static frozen = false;
	/** Targets for which a relay never answers, and the time that an opening takes. */
	static silent = new Set<string>();
	/** `host/target`: this relay does not reach this target. */
	static deadAt = new Set<string>();
	static takesMs = 2;
	/** The relay takes `?end=frame`: it says hello first. */
	static endFrame = false;
	static tries = 0;
	static most = 0;
	readonly url: URL;
	opened: Promise<{ readable: ReadableStream; writable: WritableStream }>;
	closed: Promise<{ closeCode: number; reason: string }>;
	got = "";
	/** The text frames of the page. */
	texts: string[] = [];
	taken = 0;
	left: number | null = null;
	/** The relay takes no more bytes of the page until go(). */
	stuck = false;
	rejectWrites = false;
	#go: (() => void) | null = null;
	#out!: ReadableStreamDefaultController<ArrayBuffer | string>;
	#pull: (() => void) | null = null;
	#over!: (info: { closeCode: number; reason: string }) => void;
	#lost!: (error: Error) => void;

	constructor(url: string, options?: { signal?: AbortSignal }) {
		this.url = new URL(url);
		Socket.tries++;
		this.closed = new Promise((resolve, reject) => [this.#over, this.#lost] = [resolve, reject]);
		this.closed.catch(() => {});
		Socket.most = Math.max(Socket.most, ++Socket.pending);
		if (Socket.frozen || Socket.silent.has(this.url.pathname.split("/")[2]!)) {
			this.opened = new Promise((_, reject) => options?.signal?.addEventListener("abort", () => {
				Socket.pending--;
				reject(new Error("AbortError"));
			}, { once: true }));
			this.opened.catch(() => {});
			return;
		}
		const lazy = this.url.searchParams.get("dial") === "lazy";
		const target = this.url.pathname.split("/")[2]!;
		this.opened = ticks(Socket.takesMs).then(() => {
			Socket.pending--;
			if (Socket.away.has(this.url.host) || this.url.searchParams.get("token") !== Socket.good || (!lazy && (Socket.dead.has(target) || Socket.deadAt.has(`${this.url.host}/${target}`)))) throw new Error("WebSocketError");
			if (!lazy) Socket.all.push(this);
			const readable = new ReadableStream<ArrayBuffer | string>({
				start: (c) => { this.#out = c; },
				pull: () => { this.taken++; this.#pull?.(); },
			}, { highWaterMark: 0 });
			if (Socket.endFrame && this.url.searchParams.get("end") === "frame") this.#out.enqueue('{"type":"hello","end":"frame"}');
			return { readable, writable: new WritableStream<Uint8Array | string>({ write: async (m) => {
				if (this.rejectWrites) throw new Error("write failed");
				if (this.stuck) await new Promise<void>((r) => { this.#go = r; });
				if (typeof m === "string") this.texts.push(m);
				else this.got += Buffer.from(m).toString();
			} }) };
		});
		this.opened.catch(() => {});
	}
	go(): void {
		this.stuck = false;
		this.#go?.();
	}
	/** Send `count` frames of 1000 bytes, each once the page reads. */
	async stream(count: number): Promise<void> {
		for (let i = 0; i < count; i++) {
			while (this.#out.desiredSize! <= 0 && !this.taken) await new Promise<void>((r) => { this.#pull = r; });
			this.taken = 0;
			this.#out.enqueue(new Uint8Array(1000).fill(i).buffer);
		}
	}
	/** Frames already at the browser when the relay closes. */
	frame(data: ArrayBuffer | string): void { this.#out.enqueue(data); }
	get queuedFrames(): number { return Math.max(0, -(this.#out.desiredSize ?? 0)); }

	/** The link ends with no Close. `half`: the readable side does not say so. */
	lose(half = false): void {
		this.#lost(new Error("WebSocketError"));
		if (!half) this.#out.error(new Error("WebSocketError"));
	}
	/** The relay's Close. */
	end(closeCode: number, reason: string): void {
		this.#out.close();
		this.#over({ closeCode, reason });
	}
	close(info?: { closeCode?: number }): void {
		this.left = info?.closeCode ?? 1005;
		try { this.#out.close(); } catch { /* It is closed. */ }
		this.#over({ closeCode: this.left, reason: "" });
	}
}
Object.assign(globalThis, { WebSocketStream: Socket });

export function reset(): void {
	Socket.all = [];
	Socket.away.clear();
	Socket.dead.clear();
	Socket.silent.clear();
	Socket.deadAt.clear();
	Socket.good = "t1";
	Socket.frozen = false;
	Socket.takesMs = 2;
	Socket.endFrame = false;
	Socket.pending = Socket.most = Socket.tries = 0;
}
