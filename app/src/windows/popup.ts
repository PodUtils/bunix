// SPDX-License-Identifier: 0BSD
import { key, surfaceInfo } from "./data.ts";
import type { Surface } from "./desktop.ts";
import { MAX_VIEWS, type WindowHost } from "./host.ts";
import { sameTarget, VERSION, type Target, type ToView } from "./protocol.ts";
import { windowRoute, windowURL, type WindowRoute } from "./routes.ts";

/** The window of a program that has not said its size yet. */
const START = { width: 1000, height: 700 };
const JOIN = "bunix-window-popup", ACCEPTED = "bunix-popup-accepted";
export type OpenResult = { window: Window } | { error: "blocked" | "limit" | "unavailable" };

export class PopupHost {
	readonly #host: WindowHost;
	readonly #machine: string;
	#base: URL;
	#win: Window;
	#opened = new Map<Window, { app: string; target: Target }>();
	#closed = false;

	constructor(host: WindowHost, base: URL, win: Window = window) {
		this.#host = host;
		this.#machine = host.o.machine;
		this.#base = base;
		this.#win = win;
		win.addEventListener("message", this.#join);
	}

	open(surface: Surface): OpenResult {
		const info = surfaceInfo(surface.info());
		if (!info || !key(surface.instance)) return { error: "unavailable" };
		const target: Target = { t: "surface", id: info.id, instance: surface.instance };
		for (const win of this.#opened.keys()) {
			if (!win.closed && this.#shown(win, target)) {
				win.focus();
				return { window: win };
			}
		}
		return this.#open(windowURL(this.#base, this.#machine, info.app, target), info.app, target, info.width, info.height);
	}

	/** Start a program in a new window. The window opens at once, in the click of the user, and waits for the program. */
	start(app: string): OpenResult {
		if (!key(app)) return { error: "unavailable" };
		return this.#open(windowURL(this.#base, this.#machine, app), app, { t: "app", app }, START.width, START.height);
	}

	#open(url: URL, app: string, target: Target, width: number, height: number): OpenResult {
		if (this.#closed || !this.#host.held) return { error: "unavailable" };
		for (const win of [...this.#opened.keys()]) if (win.closed) this.#opened.delete(win);
		if (this.#opened.size >= MAX_VIEWS) return { error: "limit" };
		const { availWidth, availHeight } = this.#win.screen;
		const win = this.#win.open(url.href, "_blank", `popup,width=${Math.min(width, availWidth - 40)},height=${Math.min(height, availHeight - 80)}`);
		if (!win) return { error: "blocked" };
		this.#opened.set(win, { app, target });
		return { window: win };
	}

	/** A window that started a program has the address of its document since then. */
	#shown(win: Window, target: Target): boolean {
		try {
			return sameTarget(target, windowRoute(this.#base, win.location.href)?.target);
		} catch { return false; }
	}

	#matches(win: Window, expected: { app: string; target: Target }): boolean {
		try {
			const r = windowRoute(this.#base, win.location.href);
			return r?.file === "page" && r.machine === this.#machine &&
				r.app === expected.app && sameTarget(expected.target, r.target);
		} catch { return false; }
	}

	#join = (e: MessageEvent): void => {
		if (e.data?.t !== JOIN || e.origin !== this.#base.origin || e.ports.length !== 1) return;
		const port = e.ports[0]!, win = e.source as Window, expected = this.#opened.get(win);
		if (!expected || !this.#matches(win, expected) || !sameTarget(expected.target, e.data.target) ||
			e.data.version !== VERSION || e.data.machine !== this.#machine || !this.#host.held) {
			try { port.postMessage({ t: "error", why: "target" } satisfies ToView); } finally { port.close(); }
			return;
		}
		port.postMessage({ t: ACCEPTED, version: VERSION });
		this.#host.accept(port, expected.target, () => win.closed);
	};

	close(): void {
		this.#closed = true;
		this.#win.removeEventListener("message", this.#join);
		this.#opened.clear();
	}
}

/** A live opener can have navigated to a different page. Only use a port it acknowledges. */
export async function popupPort(route: WindowRoute, win: Window, signal: AbortSignal): Promise<MessagePort | null> {
	signal.throwIfAborted();
	if (route.file !== "page" || !win.opener || win.opener.closed) return null;
	const c = new MessageChannel();
	return new Promise((done) => {
		const finish = (accepted: boolean) => {
			clearTimeout(timer);
			signal.removeEventListener("abort", cancel);
			c.port1.onmessage = c.port1.onmessageerror = null;
			if (!accepted) c.port1.close();
			done(accepted ? c.port1 : null);
		};
		const cancel = () => finish(false);
		// No guest operation precedes this reply. A slow opener can use the service worker path.
		const timer = setTimeout(cancel, 400);
		c.port1.onmessage = (e) => finish(e.data?.t === ACCEPTED && e.data.version === VERSION);
		c.port1.onmessageerror = cancel;
		signal.addEventListener("abort", cancel, { once: true });
		try {
			win.opener.postMessage({ t: JOIN, version: VERSION, machine: route.machine, target: route.target },
				win.location.origin, [c.port2]);
		} catch {
			c.port2.close();
			cancel();
		}
	});
}
