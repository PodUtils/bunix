// SPDX-License-Identifier: 0BSD
// All that a page with a machine does for the browser windows of its programs:
// it opens them, it answers those that look for the machine, and it tells them
// when it comes and goes.

import type { Surface } from "./desktop.ts";
import { listenForViews } from "./discovery.ts";
import { WindowHost, type HostOptions } from "./host.ts";
import { PageLifetime } from "./lifetime.ts";
import { PopupHost, type OpenResult } from "./popup.ts";
import { VERSION } from "./protocol.ts";

/** "ready": a page has this machine now. "departed": it has it no more. `inside`: that page is inside of the window of a program (entry.ts), and nobody sees it. */
export const changesChannel = (machine: string): string => `bunix-window-changes ${machine}`;

export interface WindowOwnerOptions extends Omit<HostOptions, "lifetime"> {
	base: URL;
}

/** Ask whether the page that has this machine is one that nobody sees. The usual page then takes the machine without a question. */
export function heldByWindow(machine: string, ms = 600): Promise<boolean> {
	if (parent !== window) return Promise.resolve(false);
	const c = new BroadcastChannel(changesChannel(machine));
	return new Promise<boolean>((done) => {
		c.onmessage = ({ data }) => data?.version === VERSION && data.t === "ready" && done(data.inside === true);
		c.postMessage({ version: VERSION, t: "query-ready" });
		setTimeout(done, ms, false);
	}).finally(() => c.close());
}

export class WindowOwner {
	readonly host: WindowHost;
	readonly #signals: BroadcastChannel;
	readonly #life = new PageLifetime();
	readonly #popups: PopupHost;
	readonly #unlisten: () => void;
	#closed = false;

	constructor(o: WindowOwnerOptions) {
		const host = this.host = new WindowHost({ ...o, lifetime: this.#life.ready });
		this.#popups = new PopupHost(host, o.base);
		this.#signals = new BroadcastChannel(changesChannel(o.machine));
		const say = (t: string) => this.#signals.postMessage({ version: VERSION, t, inside: parent !== window });
		this.#signals.onmessage = ({ data }) => {
			if (data?.version === VERSION && data.t === "query-ready" && host.held) say("ready");
		};
		this.#unlisten = navigator.serviceWorker ? listenForViews({ base: o.base, service: navigator.serviceWorker, host: (machine) => (machine === o.machine && host.held ? host : null) }) : () => {};
		if (host.held) say("ready");
	}

	/** Call these in a click of the user: the browser opens no window without one. */
	open(surface: Surface): OpenResult {
		return this.#popups.open(surface);
	}

	start(app: string): OpenResult {
		return this.#popups.start(app);
	}

	close(): void {
		if (this.#closed) return;
		this.#closed = true;
		this.host.close();
		this.#popups.close();
		this.#unlisten();
		this.#life.close();
		this.#signals.postMessage({ version: VERSION, t: "departed" });
		this.#signals.close();
	}
}
