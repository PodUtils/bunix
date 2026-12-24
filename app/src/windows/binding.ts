// SPDX-License-Identifier: 0BSD
// One browser window with a program, as the page with the machine sees it.

import { key, surfaceInfo } from "./data.ts";
import type { Surface } from "./desktop.ts";
import type { WindowHost } from "./host.ts";
import { validLifetime, waitForDeparture } from "./lifetime.ts";
import { sameTarget, VERSION, type Reason, type Target, type ToHost, type ToView } from "./protocol.ts";

const HELLO_MS = 10_000;

export class Binding {
	readonly #host: WindowHost;
	readonly #port: MessagePort;
	readonly #expected: Target;
	readonly #off = new AbortController();
	readonly #timer: ReturnType<typeof setTimeout>;
	#greeted = false;
	#surface: Surface | null = null;
	#unwatch: (() => void) | null = null;
	#shown = true;
	#dialogs = new Map<string, () => void>();

	readonly windowClosed?: () => boolean;

	constructor(host: WindowHost, port: MessagePort, expected: Target, windowClosed?: () => boolean) {
		this.windowClosed = windowClosed;
		this.#host = host;
		this.#port = port;
		this.#expected = expected;
		this.#timer = setTimeout(() => this.#fail("timeout"), HELLO_MS);
		port.onmessage = ({ data }) => {
			if (data && typeof data === "object") this.#receive(data as ToHost);
		};
		port.onmessageerror = () => this.#fail("transport");
		port.addEventListener("close", () => this.end(), { signal: this.#off.signal });
	}

	/** Also while its program starts: the machine must not go to sleep then. */
	get visible(): boolean {
		return !this.#off.signal.aborted && this.#greeted && this.#shown;
	}

	end(final?: ToView, how: "left" | "desktop" = "left"): void {
		if (this.#off.signal.aborted) return;
		this.#off.abort();
		clearTimeout(this.#timer);
		this.#unwatch?.();
		for (const off of this.#dialogs.values()) off();
		this.#dialogs.clear();
		if (final) this.#post(final);
		this.#port.onmessage = this.#port.onmessageerror = null;
		this.#port.close();
		this.#host.left(this, how);
	}

	#post(m: ToView, transfer: Transferable[] = []): void {
		this.#port.postMessage(m, transfer);
	}

	#fail(why: Reason): void {
		this.end({ t: "error", why });
	}

	get #live(): boolean {
		if (!this.#off.signal.aborted && !this.#host.held) this.#fail("ownership");
		return !this.#off.signal.aborted;
	}

	async #bind(): Promise<void> {
		const want = this.#expected;
		this.#post({ t: "starting" });
		const [surface, lifetime] = await Promise.all([this.#host.find(want), this.#host.o.lifetime]);
		if (!this.#live) return;
		const info = surface && surfaceInfo(surface.info());
		if (!surface || !info || !key(surface.instance)) return this.#fail(this.#host.o.current() ? "unavailable" : "desktop");
		const port = this.#host.show(this, surface);
		const onDesktop = () => {
			this.#host.o.onDesktop?.();
			this.end({ t: "on-desktop", target: { t: "surface", id: info.id, instance: surface.instance } });
		};
		if (!port) return onDesktop();
		this.#surface = surface;
		this.#unwatch = surface.watch((event, other) => {
			if (!this.#live) return;
			if (event === "ended") return this.end({ t: "ended" });
			if (event === "full") return onDesktop();
			const now = surfaceInfo((event === "another" && other ? other : surface).info());
			if (!now) return;
			if (event === "metadata") return this.#post({ t: "metadata", info: now });
			if (other) {
				const id = other.instance;
				if (!this.#dialogs.has(id)) this.#dialogs.set(id, other.watch((change) => {
					if (change !== "ended") return;
					this.#dialogs.get(id)?.();
					this.#dialogs.delete(id);
					this.#post({ t: "dialog-ended", instance: id });
				}));
				this.#post({ t: "another", info: now, target: { t: "surface", id: now.id, instance: id } });
			}
		});
		const { o } = this.#host;
		this.#post({ t: "surface", version: VERSION, info, instance: surface.instance, module: o.address(o.current()!.module), lifetime }, [port]);
	}

	#receive(m: ToHost): void {
		if (!this.#live) return;
		if (m.t === "detach") return this.end();
		if (!this.#greeted) {
			if (m.t !== "hello" || m.version !== VERSION) return this.#fail("version");
			if (m.machine !== this.#host.o.machine || !sameTarget(this.#expected, m.target) || !validLifetime(m.lifetime)) return this.#fail("target");
			// The process of the window can end without a word.
			void waitForDeparture(m.lifetime, this.#off.signal).then(() => this.end(), () => {});
			this.#greeted = true;
			clearTimeout(this.#timer);
			this.#host.changed();
			return void this.#bind().catch(() => this.#fail("unavailable"));
		}
		if (m.t === "visible") {
			this.#shown = m.on === true;
			this.#host.changed();
		} else if (m.t === "to-desktop") this.end(undefined, "desktop");
		else if (m.t === "close-program") this.#surface?.requestClose();
	}
}
