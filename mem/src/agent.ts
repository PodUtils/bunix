// SPDX-License-Identifier: 0BSD
// Talks to the program of the guest that stays (`serve`, images/web in
// podos). It answers each line with one line of JSON, and a question starts
// no program and takes no memory in the guest.

import { CodedError } from "./codes.ts";

/** The SDK's pipe process, as far as this file uses it. */
export interface PipeProcess {
	readonly stdin: WritableStream<Uint8Array | string>;
	readonly stdout: ReadableStream<Uint8Array>;
	kill(signal?: number | string): unknown;
}

/** Bytes. */
export interface GuestMem {
	total: number;
	free: number;
	available: number;
	/** Page cache and buffers, without shared memory (tmpfs). */
	cached: number;
	shmem: number;
	swapTotal: number;
	swapFree: number;
}

export class GuestAgent {
	#w: WritableStreamDefaultWriter<Uint8Array | string>;
	#r: ReadableStreamDefaultReader<Uint8Array>;
	#buf = "";
	#tail: Promise<unknown> = Promise.resolve();
	#dec = new TextDecoder();

	constructor(p: PipeProcess) {
		this.#w = p.stdin.getWriter();
		this.#r = p.stdout.getReader();
	}

	/** Ask one question. The answers come in the order of the questions. */
	ask(line: string): Promise<Record<string, unknown>> {
		const run = async () => {
			await this.#w.write(`${line}\n`);
			for (;;) {
				const end = this.#buf.indexOf("\n");
				if (end >= 0) {
					const out = this.#buf.slice(0, end);
					this.#buf = this.#buf.slice(end + 1);
					const a = JSON.parse(out) as Record<string, unknown>;
					if (a.ok === false) throw new CodedError("guest-refused", line);
					return a;
				}
				const { done, value } = await this.#r.read();
				if (done) throw new CodedError("guest-silent", "the program of the guest ended");
				this.#buf += this.#dec.decode(value, { stream: true });
			}
		};
		const p = this.#tail.then(run);
		this.#tail = p.catch(() => {});
		return p;
	}

	async mem(): Promise<GuestMem> {
		return await this.ask("m") as unknown as GuestMem;
	}

	/** Drop the clean page cache. */
	async dropCaches(): Promise<void> {
		await this.ask("d");
	}

	/** The programs that are stopped (Ctrl-Z, SIGSTOP) or that a debugger holds, as "name[pid]". */
	async stopped(): Promise<string[]> {
		const { stopped } = await this.ask("s") as { stopped: { pid: number; name: string }[] };
		return stopped.map((p) => `${p.name}[${p.pid}]`);
	}

	stop(): void {
		void this.#w.close().catch(() => {});
		void this.#r.cancel().catch(() => {});
	}
}
