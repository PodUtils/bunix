// SPDX-License-Identifier: 0BSD
// One display of the guest in one element of a page: it draws what changes,
// and takes the keyboard, the pointer, touch, a pen, the wheel and the
// clipboard's events. The browser draws the pointer itself, with the guest's
// picture for it, so it moves at once.
//
// It speaks with the DesktopView, which has the agent of the guest and the one
// line of all input, in plain messages (FromPane and ToPane). So a pane can be
// in the page of the desktop, or in another window that the browser keeps in a
// process of its own.

import { domButtonToLinux, domCodeToLinux } from "unkernel-sdk/core/input.ts";
import type { Hid } from "./hid.ts";
import { Keyboard } from "./keys.ts";
import { makePainter, merge, type Painter } from "./painter.ts";
import { HID_BITS, type FromPane, type ToPane } from "./pane-messages.ts";
import { DamageRing, type DisplayId, type Rect, type Screen, type ToPage } from "./protocol.ts";
import { Touch } from "./touch.ts";

/** The guest has no picture for this long: then the page shows none either. */
const BLANK_MS = 500;
/** Ctrl+Alt+End opens the settings of the page. */
const SETTINGS = (e: KeyboardEvent) => e.code === "End" && e.ctrlKey && e.altKey;
/** Linux key codes. */
const KEY_V = 47, KEY_INSERT = 110;
/** Above this many pixels the guest draws at the size of CSS pixels, because its CPU is slow. */
const SHARP_PIXELS = 2_100_000;

export interface PaneOptions {
	display: DisplayId;
	/** What the screen reader says that this is. */
	label: string;
	out: (m: FromPane) => void;
	painter?: "auto" | "webgl2" | "2d";
	/** Called after each drawing, with the parts that changed. For the tests. */
	onDraw?: ((rects: readonly Rect[], at: number) => void) | undefined;
}

export class Pane {
	readonly box: HTMLElement;
	readonly display: DisplayId;
	painter: Painter;
	/** The picture of the guest, or null. */
	screen: Screen | null = null;
	onDraw: PaneOptions["onDraw"];
	#o: PaneOptions;
	#ring: DamageRing | null = null;
	#frame = 0;
	#losses = 0;
	#blank: ReturnType<typeof setTimeout> | undefined;
	#closed = false;
	#keys = new Keyboard((code, down) => this.#input({ t: "key", code, down }), domCodeToLinux);
	/** Buttons that the user holds. */
	#buttons = new Set<number>();
	/** The last picture of the pointer, for another scale. */
	#pointer: (ToPage & { t: "cursor" })["cursor"] = null;
	#touch: Touch;
	/** What the agent of the guest can do now. */
	#agent = { known: false, up: false, devices: 0 };
	#wanted = new Set<Hid["t"]>();
	#watch: ResizeObserver;
	#asked = "";
	#stop = new AbortController();

	constructor(box: HTMLElement, o: PaneOptions) {
		this.box = box;
		this.display = o.display;
		this.#o = o;
		this.onDraw = o.onDraw;
		box.setAttribute("role", "application");
		box.setAttribute("aria-label", o.label);
		this.#touch = new Touch({ takes: (kind) => this.#takes(kind) }, (e) => this.#onRoot(e), (m, use) => this.#input(m, use));
		this.painter = this.#place(makePainter(o.painter ?? "auto", () => this.#lost()));
		box.tabIndex = 0;
		box.style.outline = "none";
		this.#listen();
		this.#watch = new ResizeObserver(() => this.resize());
		this.#watch.observe(box);
		this.#watchScale();
	}

	#out(m: FromPane): void {
		if (!this.#closed) this.#o.out(m);
	}

	/** `use`: the user does something, and does not only move over the screen. */
	#input(m: (FromPane & { t: "input" })["m"], use = true): void {
		this.#out({ t: "input", m, use });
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
		this.#out({ t: "log", text: `the browser took the GL context away (${this.#losses}); now ${this.painter.kind}` });
		if (this.screen) this.#setScreen(this.screen);
		// Without shared memory only the worker has the pixels.
		if (this.screen && !this.screen.pixels) this.#out({ t: "all" });
	}

	take(m: ToPane): void {
		switch (m.t) {
			case "screen": return this.#setScreen(m.screen);
			case "wake": return this.#wake();
			case "pixels":
				if (this.screen) for (const p of m.parts) this.painter.draw(p, p.data, 0, p.width * 4);
				this.#out({ t: "drawn" });
				return this.onDraw?.(m.parts, performance.now());
			case "cursor": return this.#cursor(m.cursor);
			case "agent": {
				const was = this.#agent.up;
				this.#agent = m;
				// A finger that stayed on the screen in a change of the worker stays down in Linux. One of an earlier page does not.
				if (!was && m.up) this.#out({ t: "now", all: this.#touch.now() });
				return;
			}
			case "forget": return this.#touch.forget();
			case "copied": {
				const { text } = m, said = (ok: boolean) => this.#out({ t: "wrote", ok });
				return void navigator.clipboard.writeText(text).then(() => said(true), () => said(false));
			}
		}
	}

	#setScreen(s: Screen | null): void {
		this.screen = s;
		this.#ring = s?.ring ? new DamageRing(s.ring) : null;
		// Without a picture the old one goes. But at a change of the size the guest has none for a moment, and that must not flash.
		clearTimeout(this.#blank);
		if (!s) return void (this.#blank = setTimeout(() => (this.painter.canvas.style.visibility = "hidden"), BLANK_MS));
		this.painter.canvas.style.visibility = "visible";
		this.painter.screen(s);
		this.#fit();
		if (s.pixels) this.#draw([{ x: 0, y: 0, width: s.width, height: s.height }]);
		this.#wake();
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
		if (!c) return void (this.box.style.cursor = "default");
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
		if (!any) return void (this.box.style.cursor = "none");
		px.getContext("2d")!.putImageData(image, 0, 0);
		const dpr = this.#scale(), url = px.toDataURL();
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

	/**
	 * A terminal counts its size in letters, and some programs have one size
	 * only: then the display of a program is smaller than its browser window.
	 * It is drawn pixel for pixel, and not larger, so letters stay sharp.
	 */
	#small(): number {
		const s = this.screen, k = this.#scale();
		return this.display && s && s.width <= Math.ceil(this.box.clientWidth * k) && s.height <= Math.ceil(this.box.clientHeight * k) ? 1 / k : 0;
	}

	#fit(): void {
		const k = this.#small(), { style } = this.painter.canvas;
		style.width = k ? `${this.screen!.width * k}px` : "100%";
		style.height = k ? `${this.screen!.height * k}px` : "100%";
	}

	/** Pixels of the guest for each CSS pixel. */
	#scale(): number {
		const dpr = window.devicePixelRatio || 1;
		return this.box.clientWidth * this.box.clientHeight * dpr * dpr > SHARP_PIXELS ? 1 : dpr;
	}

	/** Ask the guest for the size of the element. */
	resize(): void {
		this.#fit();
		const s = this.#scale(), width = Math.floor(this.box.clientWidth * s) & ~1, height = Math.floor(this.box.clientHeight * s);
		if (width < 320 || height < 200) return;
		const dpi = 96 * s, key = `${width}x${height}@${dpi}`;
		if (key === this.#asked) return;
		this.#asked = key;
		this.#out({ t: "size", width, height, dpi });
	}

	// --- the input -----------------------------------------------------------

	/** Whether programs get touch, or the pen, now. The first question asks for the device. */
	#takes(kind: Hid["t"]): boolean {
		if (!this.#wanted.has(kind)) {
			this.#wanted.add(kind);
			this.#out({ t: "device", kind });
		}
		return this.#agent.up && !!(this.#agent.devices & HID_BITS[kind]);
	}

	#listen(): void {
		const b = this.box, signal = this.#stop.signal;
		const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void, passive = false) => b.addEventListener(type, fn, { signal, passive });
		on("keydown", (e) => {
			if (e.code === "F11") return; // Full screen, of the browser.
			if (SETTINGS(e)) {
				// The way out for a person without a mouse: Linux gets the Tab key.
				e.preventDefault();
				e.stopPropagation();
				return this.#out({ t: "settings" });
			}
			const paste = !e.repeat && !e.altKey && ((e.code === "KeyV" && (e.ctrlKey || e.metaKey)) || (e.code === "Insert" && e.shiftKey));
			const waits = paste && this.#agent.known;
			if (waits) {
				this.#keys.flush();
				this.#out({ t: "paste-key", code: e.code === "KeyV" ? KEY_V : KEY_INSERT });
			}
			const copy = (e.ctrlKey || e.metaKey) && !e.altKey && (["c", "x"].includes(e.key.toLowerCase()) || e.code === "Insert");
			// The browser sends its paste event only when the key keeps its default.
			if (!waits && this.#keys.event(e, true) && !paste) e.preventDefault();
			// After its key: the view counts from the moment at which Linux gets it.
			if (!e.repeat && (copy || (e.shiftKey && e.code === "Delete"))) this.#out({ t: "copies" });
			e.stopPropagation();
		});
		on("keyup", (e) => {
			if (e.code === "F11") return;
			if (this.#keys.event(e, false)) e.preventDefault();
			e.stopPropagation();
		});
		// Another window: the element keeps the focus, and no "blur" comes to it.
		addEventListener("blur", () => this.#letGo(), { signal });
		addEventListener("focus", () => document.activeElement === b && this.#out({ t: "focus" }), { signal });
		on("focus", () => this.#out({ t: "focus" }));
		document.addEventListener("paste", (e) => {
			if (document.activeElement !== b) return;
			e.preventDefault();
			const d = e.clipboardData;
			this.#out({ t: "pasted", text: d?.getData("text/plain") || null, files: [...d?.files ?? []] });
		}, { signal });
		on("blur", () => this.#letGo());
		on("pointermove", (e) => {
			if (!this.#touch.event(e, true)) this.#move(e);
		});
		// A button that went down here can come up anywhere: without a capture, when another button was down first.
		addEventListener("mouseup", (e) => {
			if (e.target !== b && !b.contains(e.target as Node)) this.#button(e, false);
		}, { signal });
		on("pointerdown", (e) => {
			b.focus({ preventScroll: true });
			b.setPointerCapture(e.pointerId);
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
			for (const code of this.#buttons) this.#input({ t: "button", code, down: false }, false);
			this.#buttons.clear();
		});
		on("contextmenu", (e) => e.preventDefault());
		on("wheel", (e) => {
			e.preventDefault();
			this.#touch.wheel(e);
		});
		on("dragover", (e) => {
			e.preventDefault();
			if (e.dataTransfer) e.dataTransfer.dropEffect = this.#agent.up ? "copy" : "none";
		});
		on("drop", (e) => {
			e.preventDefault();
			const files = [...e.dataTransfer?.files ?? []];
			if (files.length) this.#out({ t: "files", files });
		});
	}

	/** Where on the picture this is, 0 to 1. */
	#spot(e: MouseEvent): { x: number; y: number } | null {
		const s = this.screen;
		if (!s) return null;
		// The canvas fills the box, and the picture keeps its form in it, at the top left.
		const r = this.box.getBoundingClientRect(), k = this.#small() || Math.min(r.width / s.width, r.height / s.height);
		return k ? { x: (e.clientX - r.left) / (s.width * k), y: (e.clientY - r.top) / (s.height * k) } : null;
	}

	/** The same on the whole picture of the guest, which touch and pen have for all displays together. */
	#onRoot(e: MouseEvent): { x: number; y: number } | null {
		const at = this.#spot(e), s = this.screen;
		return at && s && { x: (s.root.x + at.x * s.width) / s.root.width, y: (s.root.y + at.y * s.height) / s.root.height };
	}

	#move(e: MouseEvent): void {
		const at = this.#spot(e);
		if (!at) return;
		const { root, width, height } = this.screen!, on = (from: number, size: number, k: number) => from + Math.min(size - 1, Math.max(0, Math.floor(k * size)));
		this.#input({ t: "move", display: this.display, ...at, pixel: { x: on(root.x, width, at.x), y: on(root.y, height, at.y) } }, false);
	}

	#button(e: MouseEvent, down: boolean): void {
		const code = domButtonToLinux(e.button);
		if (code === undefined) return;
		e.preventDefault();
		// The same button up two times: after "lostpointercapture".
		if (!down && !this.#buttons.has(code)) return;
		this.#buttons[down ? "add" : "delete"](code);
		this.#move(e);
		this.#input({ t: "button", code, down });
	}

	/** The page lost the keyboard: no key stays down in the guest. The "release" goes behind a paste that still waits for its text. */
	#letGo(): void {
		this.#keys.flush();
		this.#input({ t: "release" }, false);
		this.#touch.letGo();
	}

	/** The end: nothing of the user stays on the screen of Linux. */
	end(): void {
		this.#keys.cancel();
		this.#touch.letGo();
		this.#out({ t: "now", all: this.#touch.now() });
	}

	close(): void {
		this.#stop.abort();
		this.#watch.disconnect();
		cancelAnimationFrame(this.#frame);
		clearTimeout(this.#blank);
		this.#keys.cancel();
		this.#closed = true;
		this.painter.close();
		this.box.replaceChildren();
	}
}
