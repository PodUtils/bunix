// SPDX-License-Identifier: 0BSD
// The other side of flush-worker.ts: flushes that do not stop this thread.

import type { FlushReply, FlushRequest } from "./flush-worker.ts";

interface Waiting {
	done: () => void;
	fail: (e: Error) => void;
	/** The same flush on this thread, for a browser that cannot do it in a worker. */
	here: () => void;
}

export class Flusher {
	/** False after the browser refused a second handle: use flush() then. */
	works = true;
	#worker: Worker;
	#wait = new Map<number, Waiting>();
	#id = 0;
	/** What a flush costs now, in ms: a moving mean. */
	#cost = 0;
	/**
	 * The medium is slow, so a flush is worth the way to the other thread and
	 * back, which costs about half a millisecond. On a fast medium it is not.
	 */
	slow: boolean;
	#always: boolean;
	/** The worker ended with an error: it answers nothing. */
	#dead = false;

	/** `always`: use the worker on a fast medium too (for tests). */
	constructor(worker: Worker, always = false) {
		this.#worker = worker;
		this.slow = this.#always = always;
		worker.onmessage = ({ data }: MessageEvent<FlushReply>) => {
			const w = this.#wait.get(data.id);
			// An answer that comes after the end.
			if (!w) return;
			this.#wait.delete(data.id);
			if (data.ms) this.#took(data.ms);
			if (data.absent) this.#here(w);
			else if (data.error) w.fail(Object.assign(new Error(data.error.message), { name: data.error.name }));
			else w.done();
		};
		worker.onerror = () => {
			// The worker did not start. No flush is lost: this thread does them.
			const all = [...this.#wait.values()];
			this.#wait.clear();
			this.works = false;
			this.#dead = true;
			// This also closes its handles, if it has some.
			worker.terminate();
			for (const w of all) this.#here(w);
		};
	}

	#here(w: Waiting): void {
		this.works = false;
		try {
			w.here();
			w.done();
		} catch (e) {
			w.fail(e as Error);
		}
	}

	#took(ms: number): void {
		this.#cost += (ms - this.#cost) / 8;
		this.slow = this.#always || this.#cost > (this.slow ? 1 : 2);
	}

	/** Flush on this thread. */
	now(flush: () => void): void {
		const t = performance.now();
		flush();
		this.#took(performance.now() - t);
	}

	#send(m: FlushRequest): void {
		this.#worker.postMessage(m);
	}

	flush(key: number, file: FileSystemFileHandle, here: () => void): Promise<void> {
		return new Promise((done, fail) => {
			const id = ++this.#id;
			this.#wait.set(id, { done, fail, here });
			this.#send({ id, key, file });
		});
	}

	/** Close the handle of the worker. */
	forget(key: number): Promise<void> {
		if (this.#dead) return Promise.resolve();
		return new Promise((done, fail) => {
			const id = ++this.#id;
			this.#wait.set(id, { done, fail, here: () => {} });
			this.#send({ id, key, close: true });
		});
	}

	end(): void {
		this.#dead = true;
		this.#worker.terminate();
		for (const w of this.#wait.values()) w.fail(new Error("the disk is closed"));
		this.#wait.clear();
	}
}
