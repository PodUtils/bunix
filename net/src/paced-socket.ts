// SPDX-License-Identifier: 0BSD
// A WebSocket that can stop to read. The messages of a WebSocket come as
// events and cannot wait, so a fast sender fills the heap of the page. This
// class has the interface of a WebSocket over a WebSocketStream (Chromium
// 124 and later): while it is paused, TCP stops the server.

interface Pair {
	readable: ReadableStream<ArrayBuffer | string>;
	writable: WritableStream<BufferSource>;
}
interface SocketStream {
	opened: Promise<Pair>;
	closed: Promise<unknown>;
	close(): void;
}
type SocketStreamClass = new (url: string, options: { signal: AbortSignal }) => SocketStream;

const streams = (): SocketStreamClass | undefined => (globalThis as { WebSocketStream?: SocketStreamClass }).WebSocketStream;

/** Whether this browser can stop a server through a WebSocket. */
export const canPace = (): boolean => !!streams();

/** What the owner of the socket hears, beside the handlers of its user. */
export interface SocketWatch {
	opened(): void;
	closed(): void;
}

export class PacedSocket {
	binaryType = "arraybuffer";
	bufferedAmount = 0;
	onopen: (() => void) | null = null;
	onmessage: ((event: { data: ArrayBuffer | string }) => void) | null = null;
	onerror: (() => void) | null = null;
	onclose: (() => void) | null = null;
	readonly #abort = new AbortController();
	readonly #stream: SocketStream;
	#writer: WritableStreamDefaultWriter<BufferSource> | null = null;
	#reader: ReadableStreamDefaultReader<ArrayBuffer | string> | null = null;
	#failed = false;
	#paused = false;
	#more: (() => void) | null = null;
	#closed = false;
	/** The far side closed, or the link is lost: a pause holds nothing back any more. */
	#gone = false;
	readonly #watch: SocketWatch | undefined;

	constructor(url: string, watch?: SocketWatch) {
		this.#watch = watch;
		this.#stream = new (streams()!)(url, { signal: this.#abort.signal });
		const gone = () => {
			this.#gone = true;
			this.#more?.();
		};
		this.#stream.closed.then(gone, () => {
			this.#failed = true;
			gone();
			void this.#reader?.cancel().catch(() => {});
		});
		void this.#run();
	}

	async #run(): Promise<void> {
		try {
			const { readable, writable } = await this.#stream.opened;
			this.#writer = writable.getWriter();
			this.#writer.closed.catch(() => {});
			if (this.#closed) this.#stream.close();
			else {
				this.#watch?.opened();
				this.onopen?.();
			}
			const reader = this.#reader = readable.getReader();
			while (!this.#failed && !this.#closed) {
				while (this.#paused && !this.#closed && !this.#gone) await new Promise<void>((resolve) => { this.#more = resolve; });
				const { value, done } = await reader.read();
				if (done || this.#closed) break;
				this.onmessage?.({ data: value });
			}
		} catch {
			this.onerror?.();
		}
		this.#reader?.releaseLock();
		this.#reader = null;
		this.#closed = true;
		this.onclose?.();
		this.#watch?.closed();
	}

	send(bytes: Uint8Array<ArrayBuffer>): void {
		if (this.#closed || !this.#writer) return;
		this.bufferedAmount += bytes.length;
		const gone = () => { this.bufferedAmount -= bytes.length; };
		this.#writer.write(bytes).then(gone, () => { gone(); this.close(); });
	}

	pause(): void {
		this.#paused = true;
	}

	resume(): void {
		this.#paused = false;
		this.#more?.();
		this.#more = null;
	}

	close(): void {
		if (this.#closed) return;
		this.#closed = true;
		this.resume();
		void this.#reader?.cancel().catch(() => {});
		if (this.#writer) this.#stream.close();
		else this.#abort.abort();
	}
}
