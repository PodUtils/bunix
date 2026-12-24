// SPDX-License-Identifier: 0BSD
// The programs of one session that have browser windows of their own. The page
// that has the machine makes one, and it lives as long as the session: a sleep
// or a new worker of the machine changes nothing here.

import { Binding } from "./binding.ts";
import type { ShownSurface, Surface, WindowDesktop } from "./desktop.ts";
import { target, type Target, type ToView } from "./protocol.ts";

/** Browser windows at one time, also those that wait for their program. */
export const MAX_VIEWS = 16;
/** Keep the display for a short reload before returning it to the desktop. */
const BACK_MS = 3000;
/** Allow a viewer to reconnect to its display after a slow reload. */
const REJOIN_MS = 15_000;
/** Give a program time to finish after a close request. */
const ASKS_MS = 5000;

export interface HostOptions {
	machine: string;
	/** The desktop of the guest. It starts if it must; null: it cannot. */
	desktop(): Promise<WindowDesktop | null>;
	/** The desktop if it runs. */
	current(): WindowDesktop | null;
	/** Show the desktop when the guest has no display left for this program. */
	onDesktop?(): void;
	/** The address of a file of the desktop's module. */
	address(file: string): string;
	/** This page has the machine. */
	held(): boolean;
	visibility?(anyVisible: boolean): void;
	/** The browser window of this program is closed, and the program asks the user something on the desktop. */
	asks?(surface: Surface): void;
	/** Ends when this page ends (lifetime.ts). */
	lifetime: Promise<string>;
}

interface Kept {
	surface: Surface;
	shown: ShownSurface;
	link: Binding | null;
	timer: ReturnType<typeof setTimeout> | undefined;
	off: () => void;
}

export class WindowHost {
	readonly o: HostOptions;
	readonly #links = new Set<Binding>();
	/** What a browser window shows, or showed until now, by the instance. */
	readonly #kept = new Map<string, Kept>();
	#visible = false;
	#closed = false;

	constructor(options: HostOptions) {
		this.o = options;
	}

	get held(): boolean {
		return !this.#closed && this.o.held();
	}

	accept(port: MessagePort, expected: Target, windowClosed?: () => boolean): void {
		const why = !this.held ? "ownership" : !target(expected) ? "target" : this.#links.size >= MAX_VIEWS ? "limit" : null;
		if (why) {
			port.postMessage({ t: "error", why } satisfies ToView);
			return port.close();
		}
		this.#links.add(new Binding(this, port, expected, windowClosed));
	}

	/** The window that a viewer asks for. For a program: start it. */
	async find(request: Target): Promise<Surface | null> {
		const desktop = await this.o.desktop();
		if (!desktop) return null;
		if (request.t === "app") return desktop.openApp(request.app);
		return desktop.list().find((s) => s.instance === request.instance && s.info().id === request.id) ?? null;
	}

	/** Give the picture of this surface to a viewer. Another viewer that had it loses it. null: there is no room. */
	show(link: Binding, surface: Surface): MessagePort | null {
		let kept = this.#kept.get(surface.instance);
		if (kept) {
			clearTimeout(kept.timer);
			const last = kept.link;
			kept.link = link;
			last?.end({ t: "error", why: "target" });
		} else {
			const shown = surface.show();
			if (!shown) return null;
			const off = surface.watch((event) => (event === "ended" || event === "full") && this.#forget(surface.instance));
			kept = { surface, shown, link, timer: undefined, off };
			this.#kept.set(surface.instance, kept);
		}
		return kept.shown.port();
	}

	#forget(instance: string): void {
		const kept = this.#kept.get(instance);
		if (!kept) return;
		clearTimeout(kept.timer);
		this.#kept.delete(instance);
		kept.off();
		kept.shown.close();
	}

	/** A viewer is gone. `how`: "left" can come back at once; "desktop" is an order of the user. */
	left(link: Binding, how: "left" | "desktop"): void {
		this.#links.delete(link);
		this.changed();
		for (const [instance, kept] of this.#kept) {
			if (kept.link !== link) continue;
			kept.link = null;
			if (how === "desktop" || this.#closed) {
				this.#forget(instance);
				continue;
			}
			kept.timer = setTimeout(() => {
				// A lost port also occurs on navigation and reload. Only the opener can confirm a close.
				if (!link.windowClosed?.()) {
					kept.timer = setTimeout(() => this.#forget(instance), REJOIN_MS - BACK_MS);
					return;
				}
				kept.surface.requestClose();
				kept.timer = setTimeout(() => {
					this.#forget(instance);
					this.o.asks?.(kept.surface);
				}, ASKS_MS);
			}, BACK_MS);
		}
	}

	/** Whether a browser window shows it now. */
	shows(surface: Surface): boolean {
		return !!this.#kept.get(surface.instance)?.link;
	}

	changed(): void {
		const any = [...this.#links].some((link) => link.visible);
		if (any === this.#visible) return;
		this.#visible = any;
		this.o.visibility?.(any);
	}

	/** The session ended here. The programs stay as they are: the next page that has the machine finds them. */
	close(): void {
		if (this.#closed) return;
		for (const kept of this.#kept.values()) {
			clearTimeout(kept.timer);
			kept.off();
		}
		this.#kept.clear();
		this.#closed = true;
		for (const link of [...this.#links]) link.end({ t: "paused" });
	}
}
