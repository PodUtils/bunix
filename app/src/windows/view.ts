// SPDX-License-Identifier: 0BSD
// The content of a browser window with one program: the program over all of
// it, and a card over that when there is something to say or to choose.

import { key, surfaceInfo, type SurfaceInfo } from "./data.ts";
import { PageLifetime, waitForDeparture } from "./lifetime.ts";
import { sameTarget, target, VERSION, type Reason, type Target, type ToHost, type ToView } from "./protocol.ts";
import { words } from "./words.ts";

/** What the module of the desktop gives (desktop/src/mount.ts). */
export interface ViewModule {
	mount(box: HTMLElement, port: MessagePort, o: { label: string; onPicture?: () => void; onControls?: () => void; onDraw?: (at: number) => void; onNote?: (n: { id: number; text: string; yes: string; no: string; answer: (yes: boolean) => void }) => void }): { focus(): void; close(): void; readonly shared: boolean | null };
}

export interface ViewOptions {
	/** Look for the machine again. */
	retry(): void;
	/** The window belongs to this window of the program from now on. */
	confirmed(target: Target): void;
	/** The page with the machine is gone. */
	lost(): void;
	ended(): void;
	/** Start the program of this window anew. */
	again(): void;
	/** Open one more window for the program, in a click or soon after one. False: the browser did not allow it. */
	another(info: SurfaceInfo, target: Target): boolean;
	/** This program can have a place in the Start menu: open the page for that. */
	install?: (() => void) | undefined;
	load?(address: string): Promise<ViewModule>;
}

/** A program that shows nothing for this long after its window is here has a fault. */
const PICTURE_MS = 30_000;
/** Then the user hears that a slow start is no fault. */
const SLOW_MS = 15_000;

const STYLE = `
html, body { margin: 0; height: 100%; background: #17191b; color: #eceff1; overflow: hidden; font: 15px/1.45 system-ui, sans-serif }
.screen { position: absolute; inset: 0; overflow: hidden }
.screen.old { filter: brightness(.55) }
.card { position: absolute; left: 50%; top: 50%; translate: -50% -50%; box-sizing: border-box; width: min(24rem, calc(100% - 2rem)); padding: 1.1rem 1.3rem; border-radius: 10px; background: #26292d; box-shadow: 0 8px 40px #0009; text-align: center }
.card[hidden], .card :is(button, a)[hidden] { display: none }
.card p { margin: 0 0 .3rem }
.card :is(button, a), .toast button { font: inherit; color: inherit; background: #3a3f45; border: 1px solid #555b63; border-radius: 6px; padding: .35rem .8rem; margin: .5rem .2rem 0; cursor: pointer; text-decoration: none; display: inline-block }
.card :is(button, a):focus-visible, .toast button:focus-visible { outline: 2px solid #7ab7ff; outline-offset: 1px }
.toast { position: absolute; right: .8rem; top: .8rem; max-width: 22rem }
.toast div { margin-bottom: .5rem; padding: .6rem .9rem; border-radius: 8px; background: #26292d; box-shadow: 0 4px 20px #0009 }`;

type Button = "back" | "retry" | "again" | "desktop" | "install" | "close";

export class WindowView {
	readonly screen: HTMLElement;
	readonly #o: ViewOptions;
	readonly #box = document.createElement("div");
	readonly #card = document.createElement("div");
	readonly #text = document.createElement("p");
	readonly #more = document.createElement("p");
	readonly #toast = document.createElement("div");
	readonly #buttons: Record<Button, HTMLButtonElement>;
	readonly #icon = document.createElement("link");
	readonly #off = new AbortController();
	readonly #life = new PageLifetime();
	#peer: AbortController | null = null;
	#port: MessagePort | null = null;
	#target: Target | null = null;
	#info: SurfaceInfo | null = null;
	#document: Target | null = null;
	#keys: KeyboardEvent[] = [];
	#overflow = false;
	#mounted: ReturnType<ViewModule["mount"]> | null = null;
	#timer: ReturnType<typeof setTimeout> | undefined;
	/** The program is on the screen and takes input. */
	ready = false;
	/** Times of the drawings, for the tests. */
	drawn: number[] | null = null;

	constructor(root: HTMLElement, options: ViewOptions) {
		this.#o = options;
		const { signal } = this.#off, style = document.createElement("style"), button = (text: string, fn: () => void) => {
			const b = document.createElement("button");
			b.type = "button";
			b.textContent = text;
			b.addEventListener("click", fn, { signal });
			return b;
		};
		style.textContent = STYLE;
		this.screen = document.createElement("div");
		this.screen.className = "screen";
		const hold = (e: KeyboardEvent) => {
			if (this.ready || !this.#document || e.code === "F11") return;
			e.preventDefault();
			e.stopImmediatePropagation();
			if (e.repeat || this.#overflow) return;
			if (this.#keys.length >= 256) {
				this.#overflow = true;
				this.#keys.length = 0;
				this.#tell(-2, words.keysFull, []);
				return;
			}
			this.#keys.push(new KeyboardEvent(e.type, e));
		};
		this.screen.addEventListener("keydown", hold, { capture: true, signal });
		this.screen.addEventListener("keyup", hold, { capture: true, signal });
		window.addEventListener("blur", () => {
			const down = new Map<string, KeyboardEvent>();
			for (const e of this.#keys) {
				if (e.type === "keydown") down.set(e.code, e);
				else down.delete(e.code);
			}
			for (const e of down.values()) this.#keys.push(new KeyboardEvent("keyup", e));
		}, { signal });
		this.#card.className = "card";
		this.#toast.className = "toast";
		this.#toast.setAttribute("role", "status");
		this.#text.setAttribute("role", "status");
		this.#buttons = {
			back: button(words.back, () => this.#controls(false)),
			retry: button(words.retry, () => options.retry()),
			again: button(words.again, () => options.again()),
			desktop: button(words.toDesktop, () => {
				this.#send({ t: "to-desktop" });
				this.#drop();
				this.#say(words.onDesktop, ["again"]);
				options.ended();
				// Only a window that a script opened may close itself. Another one keeps the sentence.
				window.close();
			}),
			install: button(words.install, () => options.install?.()),
			close: button(words.close, () => {
				this.#controls(false);
				this.#send({ t: "close-program" });
			}),
		};
		this.#card.append(this.#text, this.#more, ...Object.values(this.#buttons));
		this.#icon.rel = "icon";
		this.#box.append(style, this.screen, this.#card, this.#toast);
		root.append(this.#box);
		document.addEventListener("visibilitychange", () => this.#send({ t: "visible", on: !document.hidden }), { signal });
		window.addEventListener("pagehide", () => this.disconnect(), { signal });
		this.#say(words.connecting, []);
	}

	get connected(): boolean {
		return this.#port !== null;
	}

	/** The pictures come in shared memory; null: there is none yet. */
	get shared(): boolean | null {
		return this.#mounted?.shared ?? null;
	}

	/** The card with this text and these buttons; without a text it goes away. */
	#say(text: string | null, buttons: readonly Button[], more = ""): void {
		clearTimeout(this.#timer);
		this.#card.hidden = text === null;
		this.#text.textContent = text;
		this.#more.textContent = more;
		for (const [name, b] of Object.entries(this.#buttons)) b.hidden = !(buttons as readonly string[]).includes(name);
		this.screen.classList.toggle("old", text !== null && !this.ready);
	}

	#controls(on: boolean): void {
		if (!this.ready) return;
		if (!on) {
			this.#say(null, []);
			return this.#mounted?.focus();
		}
		this.#say(this.#info?.title || words.app, ["back", "desktop", ...(this.#o.install ? ["install"] as const : []), "close"], words.controls);
		this.#buttons.back.focus();
	}

	wait(target: Target): void {
		this.disconnect();
		if (this.#document && !sameTarget(this.#document, target)) this.#discardKeys();
		this.#target = target;
		this.#say(words.connecting, []);
	}

	problem(why: Reason): void {
		this.#drop();
		const gone = why === "unavailable" || why === "target";
		this.#say(words.errors[why], gone ? ["again"] : ["retry"]);
		if (gone) {
			this.#discardKeys();
			this.#o.ended();
		}
	}

	#discardKeys(): void {
		if (this.#keys.length) this.#tell(-2, words.keysChanged, []);
		this.#keys.length = 0;
		this.#overflow = false;
		this.#document = null;
	}

	/** No page has the machine: this window starts it, and that takes longer. */
	starts(): void {
		this.#say(words.machine, []);
	}

	connect(port: MessagePort, machine: string, target: Target): void {
		this.wait(target);
		if (this.#off.signal.aborted) return port.close();
		this.#port = port;
		const mine = <T extends unknown[]>(fn: (...a: T) => void) => (...a: T) => void (this.#port === port && fn(...a));
		port.onmessage = mine((e: MessageEvent<ToView>) => this.#receive(e));
		port.onmessageerror = mine(() => this.problem("transport"));
		port.addEventListener("close", mine(() => this.#lost()));
		void this.#life.ready.then(mine((lifetime: string) => {
			this.#send({ t: "hello", version: VERSION, machine, target, lifetime });
			this.#send({ t: "visible", on: !document.hidden });
		}), mine(() => this.problem("transport")));
	}

	#lost(): void {
		this.#drop();
		this.#say(words.paused, ["retry"]);
		this.#o.lost();
	}

	#send(m: ToHost): void {
		this.#port?.postMessage(m);
	}

	#receive({ data: m, ports }: MessageEvent<ToView>): void {
		switch (m.t) {
			case "starting":
				this.#say(words.starting, []);
				this.#timer = setTimeout(() => (this.#more.textContent = words.slow), SLOW_MS);
				return;
			case "error": return this.problem(Object.hasOwn(words.errors, m.why) ? m.why : "transport");
			case "on-desktop":
				if (!target(m.target) || m.target.t !== "surface" || (this.#target?.t === "surface" && !sameTarget(this.#target, m.target))) return this.problem("target");
				this.#drop();
				this.#discardKeys();
				this.#o.confirmed(m.target);
				this.#say(words.noDisplay, ["retry"]);
				this.#o.ended();
				return;
			case "ended":
				this.#discardKeys();
				this.#drop();
				this.#say(words.ended, ["again"]);
				this.#o.ended();
				return window.close();
			case "paused": return this.#lost();
			case "surface": return void this.#surface(m, ports[0]);
			case "metadata": {
				const info = surfaceInfo(m.info);
				if (info && info.id === this.#info?.id) this.#metadata(info);
				return;
			}
			case "dialog-ended":
				if (key(m.instance)) this.#tell(`dialog-${m.instance}`, "", []);
				return;
			case "another": {
				const info = surfaceInfo(m.info);
				if (!info || !target(m.target) || m.target.t !== "surface" || m.target.id !== info.id) return;
				const id = `dialog-${m.target.instance}`;
				if (this.#o.another(info, m.target)) return this.#tell(id, "", []);
				this.#tell(id, words.another(info.title.slice(0, 80)), [[words.open, () => this.#o.another(info, m.target)]], true);
			}
		}
	}

	/** A note over the program, with its buttons. Without buttons it goes by itself. */
	#tell(id: number | string, text: string, buttons: readonly (readonly [string, () => void | boolean])[], keep = false): void {
		for (const old of this.#toast.children) if ((old as HTMLElement).dataset.id === String(id)) old.remove();
		if (text) {
			const note = document.createElement("div");
			note.dataset.id = String(id);
			note.append(text, ...(buttons.length ? [document.createElement("br")] : []));
			for (const [name, fn] of buttons) {
				const b = document.createElement("button");
				b.type = "button";
				b.textContent = name;
				b.onclick = () => {
					if (fn() === false) return;
					note.remove();
					this.#mounted?.focus();
				};
				note.append(b);
			}
			this.#toast.append(note);
			if (!keep) setTimeout(() => note.remove(), buttons.length ? 30_000 : 6000);
		}
	}

	async #surface(m: ToView & { t: "surface" }, port: MessagePort | undefined): Promise<void> {
		const info = surfaceInfo(m.info), connection = this.#port, target: Target = { t: "surface", id: info?.id ?? "", instance: m.instance };
		if (m.version !== VERSION) return this.problem("version");
		if (!port || !info || !key(m.instance) || this.#info || !this.#target || (this.#target.t === "surface" && !sameTarget(this.#target, target)) || new URL(m.module).origin !== location.origin) return this.problem("target");
		const peer = this.#peer = new AbortController();
		void waitForDeparture(m.lifetime, peer.signal).then(() => this.#port === connection && this.#lost(), () => {});
		this.#target = target;
		this.#o.confirmed(target);
		this.#metadata(info);
		this.#timer = setTimeout(() => this.problem("timeout"), PICTURE_MS);
		let module: ViewModule;
		try {
			module = await (this.#o.load?.(m.module) ?? import(m.module) as Promise<ViewModule>);
		} catch {
			if (this.#port === connection) this.problem("transport");
			return;
		}
		if (this.#port !== connection) return port.close();
		this.#mounted?.close();
		this.#mounted = module.mount(this.screen, port, {
			label: words.screen,
			onPicture: () => {
				if (this.#port !== connection) return;
				this.#document = target;
				this.ready = true;
				this.#overflow = false;
				for (const event of this.#keys.splice(0)) this.screen.dispatchEvent(event);
				this.#say(null, []);
			},
			onControls: () => this.#controls(true),
			onDraw: (at) => this.drawn?.push(at),
			onNote: (n) => this.#tell(n.id, n.text, n.yes ? [[n.yes, () => n.answer(true)], [n.no, () => n.answer(false)]] : []),
		});
	}

	#metadata(info: SurfaceInfo): void {
		this.#info = info;
		document.title = words.caption(info.title);
		if (!info.icon) return;
		const c = document.createElement("canvas"), { width, height, rgba } = info.icon;
		c.width = width;
		c.height = height;
		c.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
		const href = c.toDataURL("image/png");
		if (this.#icon.href !== href) this.#icon.href = href;
		if (!this.#icon.isConnected) document.head.append(this.#icon);
	}

	/** This connection is over. The last picture stays, darker, until the next one. */
	#drop(): void {
		clearTimeout(this.#timer);
		this.#peer?.abort();
		this.#peer = null;
		this.#port?.close();
		this.#port = null;
		this.#info = null;
		this.ready = false;
	}

	disconnect(): void {
		this.#send({ t: "detach" });
		this.#drop();
	}

	close(): void {
		this.disconnect();
		this.#off.abort();
		this.#life.close();
		this.#mounted?.close();
		this.#mounted = null;
		this.#icon.remove();
		this.#box.remove();
	}
}
