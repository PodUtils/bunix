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

	constructor(worker: Worker) {
		this.#worker = worker;
		worker.onmessage = ({ data }: MessageEvent<FlushReply>) => {
			const w = this.#wait.get(data.id)!;
			this.#wait.delete(data.id);
			if (data.absent) this.#here(w);
			else if (data.error) w.fail(Object.assign(new Error(data.error.message), { name: data.error.name }));
			else w.done();
		};
		worker.onerror = () => {
			// The worker did not start. No flush is lost: this thread does them.
			const all = [...this.#wait.values()];
			this.#wait.clear();
			this.works = false;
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

	/** The file is closed on this thread. The host gives its space back only when the worker closes it too. */
	forget(key: number): void {
		this.#send({ id: 0, key, close: true });
	}

	end(): void {
		this.#worker.terminate();
		for (const w of this.#wait.values()) w.fail(new Error("the disk is closed"));
		this.#wait.clear();
	}
}
