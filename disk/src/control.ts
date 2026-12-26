// SPDX-License-Identifier: 0BSD
// The page and its disk: the disk runs in the worker of the kernel, and the
// page has no direct way to it. Both sides open a BroadcastChannel with the
// name of the disk. The page gets the reports (the host is full, the disk is
// damaged), and it can ask for the numbers, a new try, and an export.

import type { GuestDisk, SegDevice } from "./device.ts";
import { exportDisk } from "./image.ts";
import type { DiskEvent, DiskInfo, Space } from "./keeper.ts";
import { labelOf, type DiskRef } from "./machine.ts";
import type { Point } from "./super.ts";

/** What the page sees of an event: an error object does not go through a channel on each browser. */
export type DiskReport =
	| Extract<DiskEvent, { type: "space" }>
	| { type: "error"; name: string; message: string }
	/** Bytes that an export has written, and all bytes. */
	| { type: "export"; done: number; all: number };

type Ask = { ask: number; what: "info" } | { ask: number; what: "retry" } | { ask: number; what: "export"; file: FileSystemFileHandle; format: "raw" | "pack" };
/** The owner of the disk ends: it answers no more questions. */
interface Gone {
	gone: true;
}

type Answer = { answer: number; value?: unknown; error?: { name: string; message: string } };

const channelName = (r: DiskRef): string => `web-disk:${labelOf(r)}`;
const plain = (e: unknown) => ({ name: (e as Error)?.name ?? "Error", message: (e as Error)?.message ?? String(e) });

/** The side of the disk. */
export class ControlServer {
	#c: BroadcastChannel;
	#device: SegDevice<GuestDisk> | null = null;
	#closed = false;
	/** The newest space state, for a page that comes later. */
	#space: Extract<DiskEvent, { type: "space" }> = { type: "space", state: "ok" };

	constructor(r: DiskRef) {
		this.#c = new BroadcastChannel(channelName(r));
		this.#c.onmessage = ({ data }: MessageEvent<Ask | Answer | DiskReport | Gone>) => {
			// Without a disk, another tab has it, and the answer comes from there.
			if (!("ask" in data) || !this.#device) return;
			this.#do(data).then((value) => this.#say({ answer: data.ask, value }), (e) => this.#say({ answer: data.ask, error: plain(e) }));
		};
	}

	/** For DiskOptions.onEvent. */
	readonly onEvent = (e: DiskEvent): void => {
		if (e.type === "space") this.#space = e;
		this.#say(e.type === "error" ? { type: "error", ...plain(e.error) } : e);
	};

	/** The page hears the state at once: it can still show the one of an older worker of the same machine. */
	attach(d: SegDevice<GuestDisk>): void {
		this.#device = d;
		this.#say(this.#space);
	}

	#say(m: DiskReport | Answer | Gone): void {
		if (!this.#closed) this.#c.postMessage(m);
	}

	async #do(a: Ask): Promise<unknown> {
		const d = this.#device!;
		if (a.what === "info") return { ...d.disk.info(), space: this.#space.state };
		if (a.what === "retry") return d.disk.retry();
		let last = 0, point: Point | null = null;
		const out = await a.file.createWritable();
		await exportDisk(d.disk, {
			format: a.format,
			onPoint: (p) => { point = p; },
			onProgress: (done, all) => {
				if (done < all && performance.now() - last < 200) return;
				last = performance.now();
				this.#say({ type: "export", done, all });
			},
		}).pipeTo(out);
		return point;
	}

	close(): void {
		if (this.#device) this.#say({ gone: true });
		this.#closed = true;
		this.#c.close();
	}
}

/** The side of the page. Ask after the start of the kernel: before that nobody answers. */
export class DiskControl {
	#c: BroadcastChannel;
	#next = Math.floor(Math.random() * 2 ** 48);
	#wait = new Map<number, { done: (v: unknown) => void; fail: (e: Error) => void }>();
	onReport: (r: DiskReport) => void = () => {};

	constructor(r: DiskRef) {
		this.#c = new BroadcastChannel(channelName(r));
		this.#c.onmessage = ({ data }: MessageEvent<Ask | Answer | DiskReport | Gone>) => {
			if ("gone" in data) this.#drop("the disk was closed");
			if ("type" in data) this.onReport(data);
			if (!("answer" in data)) return;
			const w = this.#wait.get(data.answer);
			this.#wait.delete(data.answer);
			if (data.error) w?.fail(Object.assign(new Error(data.error.message), { name: data.error.name }));
			else w?.done(data.value);
		};
	}

	#ask(a: Record<string, unknown>): Promise<unknown> {
		return new Promise((done, fail) => {
			const ask = this.#next++;
			this.#wait.set(ask, { done, fail });
			this.#c.postMessage({ ask, ...a });
		});
	}

	info(): Promise<DiskInfo & { space: Space }> {
		return this.#ask({ what: "info" }) as Promise<DiskInfo & { space: Space }>;
	}

	/** The user made space on the host: the writes of the guest try again now. */
	async retry(): Promise<void> {
		await this.#ask({ what: "retry" });
	}

	/** Write the disk to a file that the user selected, while the guest runs. The result says which state the file has. */
	async export(file: FileSystemFileHandle, format: "raw" | "pack" = "pack"): Promise<Point> {
		return await this.#ask({ what: "export", file, format }) as Point;
	}

	#drop(why: string): void {
		for (const w of this.#wait.values()) w.fail(new Error(why));
		this.#wait.clear();
	}

	/** Questions without an answer get an error. A worker that was killed says nothing: then call this. */
	close(): void {
		this.#c.close();
		this.#drop("the control of the disk is closed");
	}
}
