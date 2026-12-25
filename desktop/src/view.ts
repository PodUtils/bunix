// SPDX-License-Identifier: 0BSD
// The guest's screen in an element of the page: it draws what changes, and
// takes the keyboard, the pointer, touch, a pen and the wheel. The browser draws the
// pointer itself, with the guest's picture for it, so it moves at once.

import { domButtonToLinux, domCodeToLinux } from "unkernel-sdk/core/input.ts";
import { Agent } from "./agent.ts";
import { Inside } from "./inside.ts";
import { InputLine, type Input } from "./line.ts";
import { words } from "./words.ts";
import { Keyboard } from "./keys.ts";
import { makePainter, merge, type Painter } from "./painter.ts";
import { DamageRing, refuse, VERSION, type Rect, type Screen, type ToGuest, type ToPage } from "./protocol.ts";
import { Speaker } from "./speaker.ts";
import { Touch } from "./touch.ts";

/** The guest has no picture for this long: then the page shows none either. */
const BLANK_MS = 500;
/** Ctrl+Alt+End opens the settings of the page. */
const SETTINGS = (e: KeyboardEvent) => e.code === "End" && e.ctrlKey && e.altKey;
/** Linux key codes. */
const KEY_V = 47, KEY_INSERT = 110, KEY_CTRL = 29;
/** Above this many pixels the guest draws at the size of CSS pixels, because its CPU is slow. */
const SHARP_PIXELS = 2_100_000;

/** How large the guest draws: as the system of the user does, with more space, or larger. */
export type Size = "auto" | "small" | "big";
const SIZES: Record<Size, number> = { auto: 1, small: 0.8, big: 1.25 };

export interface ViewOptions {
	/** The keys of the PC come to the page, also those that a browser keeps for itself in a window. */
	allKeys?: () => boolean;
	painter?: "auto" | "webgl2" | "2d";
	/** Called after each drawing, with the parts that changed. For the tests. */
	onDraw?: (rects: readonly Rect[], at: number) => void;
}

export class DesktopView extends EventTarget {
	readonly box: HTMLElement;
	readonly agent: Agent;
	readonly speaker = new Speaker();
	/** The display that this view shows. */
	readonly display = 0;
	painter: Painter;
	/** The picture of the guest, or null. */
	screen: Screen | null = null;
	/** Why the other side of the port is not used: it speaks another version. */
	refused: string | null = null;
	/** The guest reads the keyboard and the pointer. */
	input = { keyboard: false, pointer: false };
	onDraw: ViewOptions["onDraw"];
	/** The user pressed a key or a button: what is saved of the machine is old now. */
	onUse: (() => void) | null = null;
	onWindows: ((readable: ReadableStream<Uint8Array>, writable: WritableStream<Uint8Array>) => void) | null = null;
	#o: ViewOptions;
	#port: MessagePort | null = null;
	#ring: DamageRing | null = null;
	#frame = 0;
	#losses = 0;
	#blank: ReturnType<typeof setTimeout> | undefined;
	#closed = false;

	#keys = new Keyboard((code, down) => this.#key(code, down), domCodeToLinux);
	/** Buttons that the user holds. */
	#buttons = new Set<number>();
	/** The last picture of the pointer, for another scale. */
	#pointer: (ToPage & { t: "cursor" })["cursor"] = null;
	#touch: Touch;
	/** The pointer that stays on the desktop. */
	readonly inside: Inside;
	#line = new InputLine((m) => (m.t === "touch" || m.t === "pen" ? this.agent.hid(m) : this.#post(m)), () => this.dispatchEvent(new CustomEvent("input-waiting")), (client) => this.agent.sync(client), (at) => {
		const s = this.screen;
		this.agent.escape(at && s && { x: Math.min(s.width - 1, Math.max(0, Math.floor(at.x * s.width))), y: Math.min(s.height - 1, Math.max(0, Math.floor(at.y * s.height))) });
	});
	/** The screen comes from the worker that runs now. */
	live = false;
	#watch: ResizeObserver;
	#asked = "";
	#size: Size = "auto";
	#stop = new AbortController();

	constructor(box: HTMLElement, o: ViewOptions = {}) {
		super();
		this.box = box;
		this.#o = o;
		box.setAttribute("role", "application");
		box.setAttribute("aria-label", words.screen);
		this.onDraw = o.onDraw;
		this.agent = new Agent({
			write: (data) => this.#post({ t: "agent-data", data }),
			onInputWaiting: () => this.dispatchEvent(new CustomEvent("input-waiting")),
			onSettings: () => this.dispatchEvent(new CustomEvent("settings")),
			onVolume: (v) => (this.speaker.volume = v),
			onFile: (f) => this.dispatchEvent(new CustomEvent("file", { detail: f })),
			onRefused: (name) => this.dispatchEvent(new CustomEvent("file-refused", { detail: name })),
			onCopy: (n) => this.dispatchEvent(new CustomEvent("copied", { detail: n })),
			onNoCopy: (why) => this.dispatchEvent(new CustomEvent("not-copied", { detail: why })),
			drop: (why) => {
				this.dispatchEvent(new CustomEvent("log", { detail: why }));
				this.#post({ t: "agent", on: false });
			},
		});
		this.#touch = new Touch(this.agent, (e) => this.#spot(e), (m, use) => (use ? this.#send(m) : this.#line.send(m)));
		this.inside = new Inside(box, this.#stop.signal);
		this.painter = this.#place(makePainter(o.painter ?? "auto", () => this.#lost()));
		box.tabIndex = 0;
		box.style.outline = "none";
		this.#listen();
		this.#watch = new ResizeObserver(() => this.resize());
		this.#watch.observe(box);
		this.#watchScale();
	}

	// --- the picture ---------------------------------------------------------

	#place(p: Painter): Painter {
		Object.assign(p.canvas.style, { display: "block", width: "100%", height: "100%", objectFit: "contain", objectPosition: "0 0", background: "#000", touchAction: "none" });
		this.box.replaceChildren(p.canvas);
		return p;
	}

	/** The GPU took the context away. Take another one, and after two losses do without. */
	#lost(): void {
		if (this.#closed) return;
		this.#losses++;
		this.painter = this.#place(makePainter(this.#losses > 2 ? "2d" : this.#o.painter ?? "auto", () => this.#lost()));
		this.dispatchEvent(new CustomEvent("log", { detail: `the browser took the GL context away (${this.#losses}); now ${this.painter.kind}` }));
		if (this.screen) this.#setScreen(this.screen);
		// Without shared memory only the worker has the pixels.
		if (this.screen && !this.screen.pixels) this.#post({ t: "all" });
	}

	/** Take the picture and the devices from this port. Call it again after each start of the kernel's worker. */
	connect(port: MessagePort): void {
		this.#leave();
		this.#port = port;
		this.input = { keyboard: false, pointer: false };
		this.live = false;
		this.#asked = "";
		this.agent.reset();
		this.refused = null;
		this.#post({ t: "hello", version: VERSION, can: ["screen", "shared", "cursor", "input", "sound", "agent", ...(this.onWindows ? ["windows"] : [])] });
		port.onmessage = ({ data }: MessageEvent<ToPage>) => {
			// Nothing of an unknown version is read, above all no shared memory.
			this.refused = refuse(data);
			if (this.refused) {
				port.close();
				this.#port = null;
				return void this.dispatchEvent(new CustomEvent("refused", { detail: this.refused }));
			}
			port.onmessage = ({ data }: MessageEvent<ToPage>) => this.#take(data);
			this.resize();
			this.#post({ t: "agent", on: true });
		};
	}

	#post(m: ToGuest): void {
		this.#port?.postMessage(m);
	}

	/** This port gets nothing more. No key stays down behind it. */
	#leave(reconnect = true): void {
		// A Ctrl that waits for an AltGr waits on, and comes to the new worker.
		if (!reconnect) this.#keys.cancel();
		this.#line.clear(reconnect);
		this.#post({ t: "release" });
		this.#post({ t: "bye" });
		this.#port?.close();
		this.#port = null;
	}

	/** The worker behind the port ends, and another one comes with connect(). What the user types now waits for it. */
	pause(): void {
		this.#line.pause();
		this.live = false;
		// What the old worker still says counts no more, above all "the keyboard is open".
		if (this.#port) this.#port.onmessage = null;
	}

	#take(m: ToPage): void {
		// This view shows the first display.
		if ("display" in m && m.display !== this.display) return;
		switch (m.t) {
			case "screen": return this.#setScreen(m.screen);
			case "wake": return this.#wake();
			case "pixels":
				if (this.screen) this.painter.draw(m, m.data, 0, m.width * 4);
				return this.onDraw?.([m], performance.now());
			case "cursor": return this.#cursor(m.cursor);
			case "sound": return this.speaker.event(m.event, m.pcm);
			case "samples": return this.speaker.samples(m.data, m.pcm);
			case "agent":
				this.agent.reset();
				if (!m.up) this.#touch.forget();
				return void this.dispatchEvent(new CustomEvent("agent", { detail: m.up }));
			case "agent-data": {
				const greeted = this.agent.up;
				this.agent.receive(m.data);
				if (!greeted && this.agent.up) {
					// A finger that stayed on the screen in a change of the worker stays down in Linux. One of an earlier page does not.
					for (const h of this.#touch.now()) if (!this.#line.has(h.t)) this.agent.hid(h);
					this.#resumeInput();
				}
				return;
			}
			case "windows": return this.onWindows?.(m.readable, m.writable);
			case "input":
				this.input = { keyboard: m.keyboard, pointer: m.pointer };
				this.#resumeInput();
				return void this.dispatchEvent(new CustomEvent("input-ready", { detail: this.input }));
		}
	}

	#resumeInput(): void {
		// After a save, both devices must be ready. Without the agent's acknowledgements a burst of keys fills the guest queue.
		if (this.input.keyboard && (!this.agent.known || this.agent.up)) this.#line.resume();
	}

	#setScreen(s: Screen | null): void {
		this.screen = s;
		this.live = !!s;
		this.#ring = s?.ring ? new DamageRing(s.ring) : null;
		// Without a picture the old one goes. But at a change of the size the guest has none for a moment, and that must not flash.
		clearTimeout(this.#blank);
		if (s) this.painter.canvas.style.visibility = "visible";
		else this.#blank = setTimeout(() => (this.painter.canvas.style.visibility = "hidden"), BLANK_MS);
		if (s) {
			this.painter.screen(s);
			if (s.pixels) this.#draw([{ x: 0, y: 0, width: s.width, height: s.height }]);
			this.#wake();
		}
		this.dispatchEvent(new CustomEvent("screen", { detail: s && { width: s.width, height: s.height } }));
	}

	#wake(): void {
		this.#frame ||= requestAnimationFrame(() => {
			this.#frame = 0;
			const ring = this.#ring, s = this.screen;
			if (!ring || !s) return;
			const got = ring.take();
			this.#draw(got === "all" ? [{ x: 0, y: 0, width: s.width, height: s.height }] : merge(got));
		});
	}

	#draw(rects: Rect[]): void {
		const s = this.screen!;
		for (const r of rects) if (r.width > 0 && r.height > 0) this.painter.draw(r, s.pixels!, s.offset + r.y * s.stride + r.x * 4, s.stride);
		if (rects.length) this.onDraw?.(rects, performance.now());
	}

	#cursor(c: (ToPage & { t: "cursor" })["cursor"]): void {
		this.#pointer = c;
		if (!c) {
			this.inside.draw(null);
			return void (this.box.style.cursor = "default");
		}
		const px = document.createElement("canvas");
		px.width = c.width;
		px.height = c.height;
		const image = new ImageData(c.width, c.height), d = image.data;
		let any = false;
		for (let i = 0; i < d.length; i += 4) {
			const a = c.pixels[i + 3]!;
			if (!a) continue;
			any = true;
			// Straight alpha, as ImageData has it.
			for (let k = 0; k < 3; k++) d[i + k] = Math.min(255, (c.pixels[i + 2 - k]! * 255) / a);
			d[i + 3] = a;
		}
		if (!any) {
			this.inside.draw("none");
			return void (this.box.style.cursor = "none");
		}
		px.getContext("2d")!.putImageData(image, 0, 0);
		const dpr = this.#scale(), url = px.toDataURL();
		this.inside.draw({ url, width: c.width / dpr, height: c.height / dpr, hotX: c.hotX / dpr, hotY: c.hotY / dpr });
		this.box.style.cursor = `image-set(url(${url}) ${dpr}x) ${Math.round(c.hotX / dpr)} ${Math.round(c.hotY / dpr)}, default`;
	}

	/** The window went to a display with another scale, and its size in CSS pixels stayed. */
	#watchScale(): void {
		matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`).addEventListener("change", () => {
			if (this.#closed) return;
			this.#watchScale();
			this.resize();
			this.#cursor(this.#pointer);
		}, { once: true, signal: this.#stop.signal });
	}

	/** Pixels of the guest for each CSS pixel. */
	#scale(): number {
		const dpr = window.devicePixelRatio || 1;
		return this.box.clientWidth * this.box.clientHeight * dpr * dpr > SHARP_PIXELS ? 1 : dpr;
	}

	setSize(s: Size): void {
		this.#size = s;
		this.resize();
	}

	/** Ask the guest for the size of the element. */
	resize(): void {
		const s = this.#scale(), width = Math.floor(this.box.clientWidth * s) & ~1, height = Math.floor(this.box.clientHeight * s);
		if (width < 320 || height < 200 || !this.#port) return;
		const dpi = Math.round(96 * s * SIZES[this.#size]), key = `${width}x${height}@${dpi}`;
		if (key === this.#asked) return;
		this.#asked = key;
		this.#post({ t: "size", display: this.display, width, height, dpi });
		this.agent.size(width, height, dpi);
	}

	// --- the input -----------------------------------------------------------

	#key(code: number, down: boolean): void {
		this.#send({ t: "key", code, down });
	}

	#send(m: Input): void {
		this.#line.send(m);
		this.onUse?.();
	}

	#listen(): void {
		const b = this.box, signal = this.#stop.signal;
		const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void, passive = false) => b.addEventListener(type, fn, { signal, passive });
		on("keydown", (e) => {
			if (e.code === "F11" && !this.#o.allKeys?.()) return; // Full screen, of the browser.
			if (SETTINGS(e)) {
				// The way out for a person without a mouse: Linux gets the Tab key.
				e.preventDefault();
				e.stopPropagation();
				return void this.dispatchEvent(new CustomEvent("settings"));
			}
			const paste = !e.repeat && !e.altKey && ((e.code === "KeyV" && (e.ctrlKey || e.metaKey)) || (e.code === "Insert" && e.shiftKey));
			const waits = paste && this.agent.known;
			if (waits) {
				this.#keys.flush();
				this.#line.paste(e.code === "KeyV" ? KEY_V : KEY_INSERT, () => this.#pasted(!this.agent.holds));
				this.onUse?.();
			}
			const copy = (e.ctrlKey || e.metaKey) && !e.altKey && (["c", "x"].includes(e.key.toLowerCase()) || e.code === "Insert");
			// The browser sends its paste event only when the key keeps its default.
			if (!waits && this.#keys.event(e, true) && !paste) e.preventDefault();
			// A busy Linux can get the key much later.
			if (!e.repeat && (copy || (e.shiftKey && e.code === "Delete"))) this.#line.then(() => this.agent.userCopies());
			e.stopPropagation();
		});
		on("keyup", (e) => {
			if (e.code === "F11" && !this.#o.allKeys?.()) return;
			if (this.#keys.event(e, false)) e.preventDefault();
			e.stopPropagation();
		});
		// Another window: the element keeps the focus, and no "blur" comes to it.
		b.ownerDocument.defaultView?.addEventListener("blur", () => this.#letGo(), { signal });
		b.ownerDocument.addEventListener("paste", (e) => {
			if (b.ownerDocument.activeElement !== b) return;
			e.preventDefault();
			void this.#paste(e.clipboardData);
		}, { signal });
		on("blur", () => this.#letGo());
		on("pointermove", (e) => {
			if (this.#touch.event(e, true)) return;
			this.inside.moved(e);
			this.#move(e);
		});
		// A button that went down here can come up anywhere: without a capture, when another button was down first.
		b.ownerDocument.defaultView?.addEventListener("mouseup", (e) => {
			if (e.target !== b && !b.contains(e.target as Node)) this.#button(e, false);
		}, { signal });
		on("pointerdown", (e) => {
			b.focus({ preventScroll: true });
			// With the pointer inside, the browser refuses a capture, and none is needed.
			if (this.inside.on) return;
			b.setPointerCapture(e.pointerId);
			if (e.pointerType === "mouse") void this.inside.take(e);
			// For the mouse no preventDefault(): the browser would then send no mousedown and no mouseup.
			if (this.#touch.event(e, true)) e.preventDefault();
		});
		on("pointerup", (e) => void this.#touch.event(e, e.pointerType === "pen"));
		on("pointerleave", (e) => void this.#touch.event(e, false));
		// Buttons that change while another one is down come as pointermove, but always as mousedown and mouseup.
		on("mousedown", (e) => this.#button(e, true));
		on("mouseup", (e) => {
			this.#button(e, false);
		});
		// The browser took the pointer: no "mouseup" comes.
		for (const t of ["pointercancel", "lostpointercapture"] as const) on(t, (e) => {
			if (this.#touch.event(e, false)) return;
			for (const code of this.#buttons) this.#line.send({ t: "button", code, down: false });
			this.#buttons.clear();
		});
		on("contextmenu", (e) => e.preventDefault());
		on("wheel", (e) => {
			e.preventDefault();
			this.#touch.wheel(e);
		});
		on("dragover", (e) => {
			e.preventDefault();
			if (e.dataTransfer) e.dataTransfer.dropEffect = this.agent.up ? "copy" : "none";
		});
		on("drop", (e) => {
			e.preventDefault();
			for (const f of e.dataTransfer?.files ?? []) this.upload(f).catch(() => {});
		});
	}

	/** Where on the picture this is, 0 to 1. */
	#spot(e: MouseEvent): { x: number; y: number } | null {
		const s = this.screen;
		if (!s) return null;
		// The canvas fills the box, and the picture keeps its form in it, at the top left.
		const r = this.box.getBoundingClientRect(), k = Math.min(r.width / s.width, r.height / s.height), at = this.inside.at(e, r);
		return k ? { x: at.x / (s.width * k), y: at.y / (s.height * k) } : null;
	}

	#move(e: MouseEvent): void {
		const at = this.#spot(e);
		if (at) this.#line.send({ t: "move", display: this.display, ...at });
	}

	#button(e: MouseEvent, down: boolean): void {
		const code = domButtonToLinux(e.button);
		if (code === undefined) return;
		e.preventDefault();
		// The same button up two times: after "lostpointercapture".
		if (!down && !this.#buttons.has(code)) return;
		this.#buttons[down ? "add" : "delete"](code);
		this.#move(e);
		this.#send({ t: "button", code, down });
	}

	/** The page lost the keyboard: no key stays down in the guest. The "release" goes behind a paste that still waits for its text. */
	#letGo(): void {
		this.#keys.flush();
		this.#line.send({ t: "release" });
		this.#touch.letGo();
	}

	/** The answer for a paste whose text did not come: the guest gets the key, or not. */
	#pasted(go: boolean): boolean {
		if (!go) this.dispatchEvent(new CustomEvent("not-pasted"));
		return go;
	}

	#paste(d: DataTransfer | null): void {
		let done = this.#line.pasteEvent();
		const text = d?.getData("text/plain");
		if (text) {
			const install = this.agent.prepareClipboard(text);
			// Paste from a browser menu has no shortcut. Give it a place in the same input queue.
			if (!done) {
				this.#key(KEY_CTRL, true);
				this.#line.paste(KEY_V, () => false);
				done = this.#line.pasteEvent()!;
				this.#key(KEY_V, false);
				this.#key(KEY_CTRL, false);
			}
			return done(async (signal) => {
				const up = await this.agent.whenUp();
				if (signal.aborted) return false;
				const taken = up && await install();
				return !signal.aborted && this.#pasted(taken);
			});
		}
		const files = [...d?.files ?? []];
		for (const f of files) this.upload(f).catch(() => {});
		// A file or a picture goes to Downloads. Nothing on the PC: what a program of the guest copied can be pasted, but not an old text of the PC.
		done?.(files.length ? false : this.#pasted(!this.agent.holds));
	}

	/** Put a file of this PC into the guest. */
	async upload(f: File): Promise<string> {
		this.dispatchEvent(new CustomEvent("upload", { detail: { name: f.name, state: "start" } }));
		try {
			const path = await this.agent.upload(f);
			this.dispatchEvent(new CustomEvent("upload", { detail: { name: f.name, state: "done", path } }));
			return path;
		} catch (e) {
			this.dispatchEvent(new CustomEvent("upload", { detail: { name: f.name, state: "failed", why: (e as Error).message } }));
			throw e;
		}
	}

	close(): void {
		this.#stop.abort();
		this.#watch.disconnect();
		cancelAnimationFrame(this.#frame);
		this.#touch.letGo();
		for (const h of this.#touch.now()) this.agent.hid(h);
		this.#post({ t: "agent", on: false });
		this.#leave(false);
		this.agent.reset();
		this.#closed = true;
		clearTimeout(this.#blank);
		this.painter.close();
		void this.speaker.close();
		this.box.replaceChildren();
	}
}
