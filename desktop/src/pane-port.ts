// SPDX-License-Identifier: 0BSD
// Joins a pane with the pictures of its display, which come from the kernel's
// worker on a port of their own. A window that the browser keeps in the
// process of the desktop's page reads them from shared memory. Another one
// cannot have that: then the worker sends the pixels of what changed.

import type { Pane } from "./pane.ts";
import type { FromPane } from "./pane-messages.ts";
import { refuse, VERSION, type ToOutlet, type ToPage } from "./protocol.ts";

/** The pane's messages "all" and "drawn" go to `out` of this, and not to the view. A new port replaces the last one. */
export class PanePort {
	#pane: Pane;
	#port: MessagePort | null = null;
	/** Whether the pictures come in shared memory; null: not known yet. */
	shared: boolean | null = null;
	/** Counts how often the guest gave the display another picture. For the tests. */
	screens = 0;
	/** The worker behind the port speaks another version. */
	onRefused: ((why: string) => void) | null = null;

	constructor(pane: Pane) {
		this.#pane = pane;
		document.addEventListener("visibilitychange", () => this.#post({ t: "look", on: !document.hidden }));
	}

	#post(m: ToOutlet): void {
		this.#port?.postMessage(m);
	}

	connect(port: MessagePort): void {
		this.#port?.close();
		this.#port = port;
		const greet = (shared: boolean) => {
			this.shared = shared;
			port.onmessageerror = null;
			port.onmessage = ({ data }: MessageEvent<ToPage>) => {
				if (data.t === "screen") this.screens++;
				if (data.t === "screen" || data.t === "wake" || data.t === "pixels" || data.t === "cursor") this.#pane.take(data);
			};
			this.#post({ t: "hello", version: VERSION, can: shared ? ["shared"] : [] });
			this.#post({ t: "look", on: !document.hidden });
		};
		// Shared memory does not come to another process: the browser gives an error in its place.
		port.onmessageerror = () => greet(false);
		port.onmessage = ({ data }: MessageEvent<ToPage>) => {
			const why = refuse(data);
			if (why) {
				port.close();
				return this.onRefused?.(why);
			}
			greet(data.t === "hello" && !!data.probe);
		};
	}

	/** Returns whether the message was for the worker. */
	out(m: FromPane): boolean {
		if (m.t !== "all" && m.t !== "drawn") return false;
		this.#post({ t: m.t });
		return true;
	}

	close(): void {
		this.#port?.close();
		this.#port = null;
	}
}
