// SPDX-License-Identifier: 0BSD
// The controller of a browser window with a program: it finds the page that has
// the machine, or starts one, and finds it again when that page goes away.

import { connectWindow, WindowProblem } from "./connect.ts";
import { locate } from "./discovery.ts";
import { changesChannel } from "./owner.ts";
import { popupPort } from "./popup.ts";
import { VERSION, type Target } from "./protocol.ts";
import { windowRoute, windowURL, type WindowRoute } from "./routes.ts";
import { WindowView, type ViewOptions } from "./view.ts";

export interface ProgramPageOptions {
	base: URL;
	/** Start a page that has the machine. */
	begin(machine: string, signal: AbortSignal): Promise<void>;
	/** This program has a record for the Start menu, or can have one. */
	install?: (route: WindowRoute) => void;
	load?: ViewOptions["load"];
}

export class ProgramPage {
	readonly view: WindowView;
	readonly #route: WindowRoute;
	readonly #o: ProgramPageOptions;
	readonly #signals: BroadcastChannel;
	readonly #off = new AbortController();
	#attempt: AbortController | null = null;
	#timer: ReturnType<typeof setTimeout> | undefined;
	#wanted: Target;
	#first = true;
	#ended = false;
	#away = false;
	#again = false;

	constructor(root: HTMLElement, o: ProgramPageOptions) {
		this.#o = o;
		const route = windowRoute(o.base, location.href);
		if (!route || route.file !== "page" || route.install) throw new WindowProblem("target");
		this.#route = route;
		this.#wanted = route.target;
		const { signal } = this.#off, { install, load } = o;
		this.view = new WindowView(root, {
			retry: () => { this.#ended = false; void this.start(); },
			confirmed: (wanted) => {
				this.#wanted = wanted;
				// A reload shows the same document, and not another one of this program.
				if (wanted.t === "surface") history.replaceState(history.state, "", windowURL(o.base, route.machine, route.app, wanted));
			},
			lost: () => this.#hint(),
			ended: () => { this.#ended = true; },
			again: () => {
				this.#ended = false;
				this.#wanted = { t: "app", app: route.app };
				history.replaceState(history.state, "", windowURL(o.base, route.machine, route.app));
				void this.start();
			},
			another: ({ app, width, height }, target) => {
				if (target.t !== "surface") return false;
				return !!open(windowURL(o.base, route.machine, app, target), "_blank", `popup,width=${Math.min(width, screen.availWidth - 40)},height=${Math.min(height, screen.availHeight - 80)}`);
			},
			install: install && (() => install(route)), ...(load ? { load } : {}),
		});
		this.#signals = new BroadcastChannel(changesChannel(route.machine));
		this.#signals.onmessage = ({ data }) => {
			if (data?.version === VERSION && (data.t === "ready" || data.t === "departed")) this.#hint();
		};
		navigator.serviceWorker.addEventListener("controllerchange", () => this.#hint(), { signal });
		document.addEventListener("visibilitychange", () => { if (!document.hidden) this.#hint(); }, { signal });
		addEventListener("pagehide", () => {
			this.#away = true;
			this.#attempt?.abort();
			clearTimeout(this.#timer);
		}, { signal });
		addEventListener("pageshow", (e) => {
			this.#away = false;
			if (e.persisted) this.#hint();
		}, { signal });
	}

	/** Something changed, and this window has no machine: look again. */
	#hint(): void {
		if (this.#off.signal.aborted || this.#away || document.hidden || this.#ended || this.view.connected) return;
		if (this.#attempt) return void (this.#again = true);
		clearTimeout(this.#timer);
		this.#timer = setTimeout(() => void this.start(), 50);
	}

	async start(): Promise<void> {
		if (this.#attempt || this.#ended || this.#off.signal.aborted || this.#away || document.hidden) return;
		clearTimeout(this.#timer);
		const attempt = this.#attempt = new AbortController(), wanted = this.#wanted, direct = this.#first;
		this.#first = this.#again = false;
		this.view.wait(wanted);
		try {
			const port = await connectWindow({
				route: this.#route,
				popup: (_, signal) => (direct ? popupPort(this.#route, window, signal) : null),
				begin: (machine, signal) => {
					this.view.starts();
					return this.#o.begin(machine, signal);
				},
				locate: (t, signal) => {
					const sw = navigator.serviceWorker.controller;
					return sw ? locate(sw, t, signal) : Promise.resolve({ t: "busy" });
				},
			}, wanted, attempt.signal);
			if (attempt.signal.aborted) return port.close();
			this.view.connect(port, this.#route.machine, wanted);
		} catch (e) {
			if (!attempt.signal.aborted) this.view.problem(e instanceof WindowProblem ? e.why : "transport");
		} finally {
			this.#attempt = null;
			if (this.#again) this.#hint();
		}
	}

	close(): void {
		this.#off.abort();
		this.#attempt?.abort();
		clearTimeout(this.#timer);
		this.#signals.close();
		this.view.close();
	}
}
