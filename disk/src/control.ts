// SPDX-License-Identifier: 0BSD
// The page and its disk: the disk runs in the worker of the kernel, and the
// page has no direct way to it. Both sides open a BroadcastChannel with the
// name of the disk. The page gets the reports (the host is full, the disk is
// damaged), and it can ask for the numbers, a new try, and an export.

import type { SegDevice } from "./device.ts";
import type { DiskInfo } from "./disk.ts";
import { exportDisk } from "./image.ts";
import type { DiskEvent, Space } from "./keeper.ts";

/** What the page sees of an event: an error object does not go through a channel on each browser. */
export type DiskReport =
	| { type: "space"; state: Space }
	| { type: "error"; name: string; message: string }
	/** Bytes that an export has written, and all bytes. */
	| { type: "export"; done: number; all: number };

type Ask = { ask: number; what: "info" } | { ask: number; what: "retry" } | { ask: number; what: "export"; file: FileSystemFileHandle; format: "raw" | "pack" };
type Answer = { answer: number; value?: unknown; error?: { name: string; message: string } };

const channelName = (path: string): string => `web-disk:${path}`;
const plain = (e: unknown) => ({ name: (e as Error)?.name ?? "Error", message: (e as Error)?.message ?? String(e) });

/** The side of the disk. */
export class ControlServer {
	#c: BroadcastChannel;
	#device: SegDevice | null = null;
	/** The newest space state, for a page that comes later. */
	#space: Space = "ok";

	constructor(path: string) {
		this.#c = new BroadcastChannel(channelName(path));
		this.#c.onmessage = ({ data }: MessageEvent<Ask | Answer | DiskReport>) => {
			if (!("ask" in data)) return;
			this.#do(data).then((value) => this.#say({ answer: data.ask, value }), (e) => this.#say({ answer: data.ask, error: plain(e) }));
		};
	}

	/** For DiskOptions.onEvent. */
	readonly onEvent = (e: DiskEvent): void => {
		if (e.type === "space") this.#space = e.state;
		this.#say(e.type === "error" ? { type: "error", ...plain(e.error) } : e);
	};

	attach(d: SegDevice): void {
		this.#device = d;
	}

	#say(m: DiskReport | Answer): void {
		this.#c.postMessage(m);
	}

	async #do(a: Ask): Promise<unknown> {
		const d = this.#device;
		if (!d) throw new Error("the disk is not open");
		if (a.what === "info") return { ...d.disk.info(), space: this.#space };
		if (a.what === "retry") return d.disk.retry();
		let last = 0;
		const out = await a.file.createWritable();
		await exportDisk(d.disk, {
			format: a.format,
			onProgress: (done, all) => {
				if (done < all && performance.now() - last < 200) return;
				last = performance.now();
				this.#say({ type: "export", done, all });
			},
		}).pipeTo(out);
	}

	close(): void {
		this.#c.close();
	}
}

/** The side of the page. */
export class DiskControl {
	#c: BroadcastChannel;
	#next = Math.floor(Math.random() * 2 ** 48);
	#wait = new Map<number, { done: (v: unknown) => void; fail: (e: Error) => void }>();
	onReport: (r: DiskReport) => void = () => {};

	constructor(path: string) {
		this.#c = new BroadcastChannel(channelName(path));
		this.#c.onmessage = ({ data }: MessageEvent<Ask | Answer | DiskReport>) => {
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

	/** Write the disk to a file that the user selected, while the guest runs. */
	async export(file: FileSystemFileHandle, format: "raw" | "pack" = "pack"): Promise<void> {
		await this.#ask({ what: "export", file, format });
	}

	close(): void {
		this.#c.close();
	}
}
