// SPDX-License-Identifier: 0BSD
// The guest's desktop on the page: the connection to the kernel's worker, the
// agent of the guest, the sound, and the one line of all input. The picture
// and the devices of the user are in a Pane (pane.ts): one for the desktop,
// and one more for each program that has a browser window of its own (join()).

import { Agent } from "./agent.ts";
import { InputLine } from "./line.ts";
import { words } from "./words.ts";
import type { Painter } from "./painter.ts";
import { Pane } from "./pane.ts";
import type { FromPane, ToPane } from "./pane-messages.ts";
import { refuse, VERSION, type DisplayId, type Rect, type Screen, type ToGuest, type ToPage } from "./protocol.ts";
import { Speaker } from "./speaker.ts";

/** Linux key codes. */
const KEY_V = 47, KEY_CTRL = 29;
/** A click that brings a window to the front comes this soon after the focus. Linux takes the click as it is on a desktop: to bring the program to the front once more would close the menu that it opened. */
const CLICK_MS = 120;

/** How large the guest draws: as the system of the user does, with more space, or larger. */
export type Size = "auto" | "small" | "big";
const SIZES: Record<Size, number> = { auto: 1, small: 0.8, big: 1.25 };

export interface ViewOptions {
	/** What goes to full screen: an element around the box with all that lies over the picture. */
	frame?: HTMLElement;
	painter?: "auto" | "webgl2" | "2d";
	/** Called after each drawing, with the parts that changed. For the tests. */
	onDraw?: (rects: readonly Rect[], at: number) => void;
}

export class DesktopView extends EventTarget {
	readonly box: HTMLElement;
	readonly agent: Agent;
	readonly speaker = new Speaker();
	/** The pane of the whole desktop, which is the first display. */
	readonly pane: Pane;
	/** Why the other side of the port is not used: it speaks another version. */
	refused: string | null = null;
	/** The guest reads the keyboard and the pointer. */
	input = { keyboard: false, pointer: false };
	/** The user pressed a key or a button: what is saved of the machine is old now. */
	onUse: (() => void) | null = null;
	/** The screen comes from the worker that runs now. */
	live = false;
	#o: ViewOptions;
	#port: MessagePort | null = null;
	#line = new InputLine((m) => (m.t === "touch" || m.t === "pen" ? this.agent.hid(m) : m.t === "front" ? this.agent.front(m.display, m.click) : this.#post(m)), () => this.dispatchEvent(new CustomEvent("input-waiting")), (client) => this.agent.sync(client), (at) => this.agent.escape(at));
	/** Each pane, by its display, and the one that the user had last. */
	#panes = new Map<DisplayId, (m: ToPane) => void>();
	#front: DisplayId;
	/** A window that got the focus, and perhaps a click comes with it. */
	#soon: ReturnType<typeof setTimeout> | undefined;
	/** Who waits for the clipboard of the PC. */
	#wrote: ((ok: boolean) => void) | null = null;
	#want: { width: number; height: number; dpi: number } | null = null;
	#size: Size = "auto";

	constructor(box: HTMLElement, o: ViewOptions = {}) {
		super();
		this.box = box;
		this.#o = o;
		this.agent = new Agent({
			write: (data) => this.#post({ t: "agent-data", data }),
			onChange: () => this.#told(),
			onWindows: (d) => this.dispatchEvent(new CustomEvent("windows", { detail: d })),
			onInputWaiting: () => this.dispatchEvent(new CustomEvent("input-waiting")),
			onSettings: () => this.dispatchEvent(new CustomEvent("settings")),
			onVolume: (v) => (this.speaker.volume = v),
			onFile: (f) => this.dispatchEvent(new CustomEvent("file", { detail: f })),
			onRefused: (name) => this.dispatchEvent(new CustomEvent("file-refused", { detail: name })),
			onCopy: (n) => this.dispatchEvent(new CustomEvent("copied", { detail: n })),
			onNoCopy: (why) => this.dispatchEvent(new CustomEvent("not-copied", { detail: why })),
			copy: (text) => this.#copy(text),
			drop: (why) => {
				this.dispatchEvent(new CustomEvent("log", { detail: why }));
				this.#post({ t: "agent", on: false });
			},
		});
		// The pane speaks before its constructor ends.
		const early: FromPane[] = [];
		let out = (m: FromPane): void => void early.push(m);
		this.pane = new Pane(box, { display: 0, label: words.screen, painter: o.painter ?? "auto", onDraw: o.onDraw, out: (m) => out(m) });
		this.#front = this.pane.display;
		this.#panes.set(this.pane.display, (m) => this.pane.take(m));
		out = (m) => this.#from(this.pane.display, m);
		early.forEach(out);
	}

	get painter(): Painter {
		return this.pane.painter;
	}

	/** The picture of the guest, or null. */
	get screen(): Screen | null {
		return this.pane.screen;
	}

	get onDraw(): ViewOptions["onDraw"] {
		return this.pane.onDraw;
	}

	set onDraw(fn: ViewOptions["onDraw"]) {
		this.pane.onDraw = fn;
	}

	// --- the panes -------------------------------------------------------------

	/**
	 * One more pane, for a display after the first one. Give what it says to
	 * `out`; what it must know comes out of `take`. Its pictures go another way
	 * (showDisplay()).
	 */
	join(display: DisplayId, take: (m: ToPane) => void): { out: (m: FromPane) => void; leave: () => void } {
		this.#panes.set(display, take);
		take(this.#facts());
		const mine = () => this.#panes.get(display) === take;
		return {
			out: (m) => mine() && this.#from(display, m),
			leave: () => {
				if (!mine()) return;
				this.#panes.delete(display);
				if (this.#front === display) {
					this.#front = this.pane.display;
					this.#line.send({ t: "release" });
				}
			},
		};
	}

	/** Turn a display after the first one on, with this size, or off. */
	setDisplay(display: DisplayId, size: { width: number; height: number; dpi: number } | null): void {
		this.#post(size ? { t: "size", display, ...size } : { t: "off", display });
	}

	/** The pictures of a display after the first one go to this port, until the worker is another one ("connected"). */
	showDisplay(display: DisplayId, port: MessagePort): void {
		if (this.#port) this.#port.postMessage({ t: "show", display, port } satisfies ToGuest, [port]);
		else port.close();
	}

	#facts(): ToPane {
		return { t: "agent", known: this.agent.known, up: this.agent.up, devices: this.agent.devices };
	}

	/** The display that the user had last. */
	get front(): DisplayId {
		return this.#front;
	}

	/** Tell a pane again what it must know. */
	tell(display: DisplayId): void {
		this.#panes.get(display)?.(this.#facts());
	}

	#told(): void {
		for (const take of this.#panes.values()) take(this.#facts());
	}

	/** Put a text into the clipboard of the PC. Only the window that the user has before them may do it. */
	#copy(text: string): Promise<void> {
		this.#wrote?.(false);
		return new Promise((done, no) => {
			this.#wrote = (ok) => {
				this.#wrote = null;
				if (ok) done();
				else no(new Error("the browser did not take the text"));
			};
			(this.#panes.get(this.#front) ?? ((m) => this.pane.take(m)))({ t: "copied", text });
		});
	}

	#from(display: DisplayId, m: FromPane): void {
		switch (m.t) {
			case "input":
				// A key of another window than the last one goes to the program of that window.
				if (m.use) this.#toFront(display, m.m.t !== "key");
				this.#line.send(m.m);
				return m.use ? this.onUse?.() : undefined;
			case "focus":
				clearTimeout(this.#soon);
				return void (this.#soon = setTimeout(() => this.#toFront(display, false), CLICK_MS));
			case "paste-key":
				this.#toFront(display, false);
				this.#line.paste(m.code, () => this.#pasted(!this.agent.holds));
				return this.onUse?.();
			case "pasted": return this.#paste(m.text, m.files);
			// A busy Linux can get the key much later.
			case "copies": return this.#line.then(() => this.agent.userCopies());
			case "wrote": return this.#wrote?.(m.ok);
			case "files": return m.files.forEach((f) => this.upload(f).catch(() => {}));
			case "now":
				// Another pane knows nothing of the finger of the user.
				if (display === this.#front) for (const h of m.all) if (!this.#line.has(h.t)) this.agent.hid(h);
				return;
			case "device": return void this.agent.takes(m.kind);
			case "settings": return void this.dispatchEvent(new CustomEvent("settings"));
			case "log": return void this.dispatchEvent(new CustomEvent("log", { detail: m.text }));
			case "size":
				if (display === this.pane.display) {
					this.#want = m;
					this.#ask();
				}
				return;
			case "all":
			case "drawn":
				if (display === this.pane.display) this.#post({ t: m.t });
		}
	}

	/** Another window of the browser has the user now: its program gets the keys. */
	#toFront(display: DisplayId, click: boolean): void {
		clearTimeout(this.#soon);
		if (display === this.#front) return;
		this.#front = display;
		this.#line.send({ t: "front", display, click });
	}

	// --- the connection --------------------------------------------------------

	/** Take the picture and the devices from this port. Call it again after each start of the kernel's worker. */
	connect(port: MessagePort): void {
		this.#leave();
		this.#port = port;
		this.input = { keyboard: false, pointer: false };
		this.live = false;
		this.agent.reset();
		this.refused = null;
		this.#post({ t: "hello", version: VERSION, can: ["screen", "shared", "cursor", "input", "sound", "agent", "displays"] });
		port.onmessage = ({ data }: MessageEvent<ToPage>) => {
			// Nothing of an unknown version is read, above all no shared memory.
			this.refused = refuse(data);
			if (this.refused) {
				port.close();
				this.#port = null;
				return void this.dispatchEvent(new CustomEvent("refused", { detail: this.refused }));
			}
			port.onmessage = ({ data }: MessageEvent<ToPage>) => this.#take(data);
			this.#ask();
			this.#post({ t: "agent", on: true });
			this.dispatchEvent(new CustomEvent("connected"));
		};
	}

	#post(m: ToGuest): void {
		this.#port?.postMessage(m);
	}

	/** This port gets nothing more. No key stays down behind it. A Ctrl that waits for an AltGr (keys.ts) waits on, and comes to the new worker. */
	#leave(reconnect = true): void {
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
		switch (m.t) {
			case "screen":
				this.live = !!m.screen;
				this.pane.take(m);
				return void this.dispatchEvent(new CustomEvent("screen", { detail: m.screen && { width: m.screen.width, height: m.screen.height } }));
			case "wake":
			case "pixels":
			case "cursor": return this.pane.take(m);
			case "sound": return this.speaker.event(m.event, m.pcm);
			case "samples": return this.speaker.samples(m.data, m.pcm);
			case "agent":
				this.agent.reset();
				if (!m.up) for (const take of this.#panes.values()) take({ t: "forget" });
				return void this.dispatchEvent(new CustomEvent("agent", { detail: m.up }));
			case "agent-data": {
				const greeted = this.agent.up;
				this.agent.receive(m.data);
				if (greeted || !this.agent.up) return;
				this.#resumeInput();
				return void this.dispatchEvent(new CustomEvent("agent-up"));
			}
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

	// --- the size ----------------------------------------------------------------

	setSize(s: Size): void {
		this.#size = s;
		this.#ask();
	}

	/** Ask the guest for the size of the element. */
	resize(): void {
		this.pane.resize();
	}

	/** Pixels for each inch in the guest, for `dpi` of a pane: all displays have the same factor of the user. */
	dpi(dpi: number): number {
		return Math.round(dpi * SIZES[this.#size]);
	}

	#ask(): void {
		if (!this.#want || !this.#port) return;
		const { width, height } = this.#want, dpi = this.dpi(this.#want.dpi);
		this.#post({ t: "size", display: this.pane.display, width, height, dpi });
		this.agent.size(width, height, dpi);
	}

	// --- the clipboard and files -----------------------------------------------------

	/** The answer for a paste whose text did not come: the guest gets the key, or not. */
	#pasted(go: boolean): boolean {
		if (!go) this.dispatchEvent(new CustomEvent("not-pasted"));
		return go;
	}

	#key(code: number, down: boolean): void {
		this.#line.send({ t: "key", code, down });
		this.onUse?.();
	}

	#paste(text: string | null, files: readonly File[]): void {
		let done = this.#line.pasteEvent();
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

	/** Full screen, with the keys that a browser keeps for itself in a window. */
	async fullScreen(): Promise<void> {
		// With the questions and the settings of the page, which lie over the picture.
		await (this.#o.frame ?? this.box).requestFullscreen();
		await (navigator as { keyboard?: { lock?(): Promise<void> } }).keyboard?.lock?.().catch(() => {});
		this.box.focus();
	}

	close(): void {
		this.pane.end();
		this.#post({ t: "agent", on: false });
		this.#leave(false);
		this.agent.reset();
		this.pane.close();
		void this.speaker.close();
	}
}
