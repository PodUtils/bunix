// SPDX-License-Identifier: 0BSD
// Test doubles: a transport in memory whose far end obeys the credit, and
// the events that NetStack would get.

import { NetError, type Answer, type Channel, type ChannelEvents, type Link, type Target, type Transport } from "../src/transport.ts";
import type { NetConnection, NetConnectionEvents } from "../src/unkernel.ts";

/** The far end of one channel. */
export class Far {
	readonly target: Target;
	readonly events: ChannelEvents;
	credit: number;
	got: Uint8Array[] = [];
	ended = false;
	reset = false;
	/** Bytes that wait for credit. */
	queue: Uint8Array[] = [];
	#ending = false;
	#over = false;

	constructor(target: Target, credit: number, events: ChannelEvents) {
		this.target = target;
		this.credit = credit;
		this.events = events;
	}

	/** The far end writes; only what the credit allows goes to the page. */
	write(bytes: Uint8Array): void {
		this.queue.push(bytes);
		this.flush();
	}

	flush(): void {
		while (this.queue.length && this.credit > 0 && !this.reset) {
			const bytes = this.queue.shift()!;
			const now = bytes.subarray(0, this.credit);
			if (now.length < bytes.length) this.queue.unshift(bytes.subarray(now.length));
			this.credit -= now.length;
			this.events.data(now.slice());
		}
		if (this.#ending && !this.queue.length && !this.reset) {
			this.#ending = false;
			this.events.ended();
			this.settle(true);
		}
	}

	end(): void {
		this.#ending = true;
		this.flush();
	}

	settle(farEnded: boolean): void {
		if (farEnded) this.#over = true;
		if (this.#over && this.ended && !this.reset) this.events.closed(null);
	}
}

export class Memory implements Transport {
	link: Link = { state: "up", rttMs: 0 };
	onLink: ((link: Link) => void) | null = null;
	udp = true;
	headroom = 0;
	bounded = true;
	far: Far[] = [];
	names: Record<string, Answer> = {};
	asked: string[] = [];
	/** Set it to make each question fail. */
	broken = false;

	open(target: Target, credit: number, events: ChannelEvents): Channel {
		const far = new Far(target, credit, events);
		this.far.push(far);
		return {
			send(bytes) {
				far.got.push(bytes);
				queueMicrotask(() => { if (!far.reset) events.sent(bytes.length); });
			},
			credit(count) {
				far.credit += count;
				far.flush();
			},
			end() {
				far.ended = true;
				far.settle(false);
			},
			reset() { far.reset = true; },
		};
	}

	resolve(name: string, family: 4 | 6): Promise<Answer> {
		this.asked.push(`${name}/${family}`);
		if (this.broken) return Promise.reject(new NetError("EAGAIN", "no answer"));
		const answer = this.names[`${name}/${family}`];
		if (answer) return Promise.resolve(answer);
		return name in this.names ? Promise.resolve({ addresses: [], ttl: 60 }) : Promise.reject(new NetError("ENOTFOUND", name));
	}

	close(): void {
		this.link = { state: "closed", rttMs: 0 };
	}
}

/** What the guest saw of one connection. */
export class Guest implements NetConnectionEvents {
	log: string[] = [];
	bytes = 0;
	parts: Uint8Array[] = [];
	error: Error | null = null;
	drains = 0;
	/** Its connection, for a program that closes its side when it hears the end. */
	closes: NetConnection | null = null;
	#wait: Array<() => void> = [];

	onConnect(): void { this.log.push("connect"); this.#tell(); }
	onData(data: Uint8Array): void {
		this.bytes += data.length;
		this.parts.push(data);
		this.#tell();
	}
	onEnd(): void {
		this.log.push("end");
		this.closes?.end();
		this.#tell();
	}
	onDrain(): void { this.drains++; }
	onClose(error: Error | null): void {
		this.error = error;
		this.log.push(error ? "error" : "close");
		this.#tell();
	}
	get text(): string { return Buffer.concat(this.parts).toString("latin1"); }
	#tell(): void { for (const f of this.#wait.splice(0)) f(); }
	/** Wait until `test` is true. */
	async until(test: () => boolean, ms = 5000): Promise<void> {
		const end = Date.now() + ms;
		while (!test()) {
			const left = end - Date.now();
			if (left <= 0) throw new Error(`no such event in ${ms} ms; log: ${this.log.join(" ")}; ${this.bytes} bytes`);
			let timer: NodeJS.Timeout | undefined;
			await new Promise<void>((r) => { this.#wait.push(r); timer = setTimeout(r, left); });
			clearTimeout(timer);
		}
	}
}

export const ticks = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms));
