// SPDX-License-Identifier: 0BSD
// The windows of the guest's programs, and the displays that some of them have
// for themselves (guest/windows.c). The page shows such a display in a browser
// window of its own: show() joins the two.

import type { FromPane, ToPane } from "./pane-messages.ts";
import type { DisplayId } from "./protocol.ts";
import type { DesktopView } from "./view.ts";

export interface Icon {
	width: number;
	height: number;
	/** Straight alpha, as ImageData has it. */
	rgba: Uint8ClampedArray<ArrayBuffer>;
}

/** A window of a program, as X and the window manager know it. */
export interface ProgramWindow {
	id: number;
	/** The window that this dialog belongs to, or 0. */
	parent: number;
	/** The display that it is on; 0 is the desktop. */
	display: DisplayId;
	width: number;
	height: number;
	dialog: boolean;
	full: boolean;
	pid: number;
	/** The unit of systemd that the program runs in, or "". */
	unit: string;
	/** WM_CLASS, the name of the kind of program. */
	kind: string;
	/** Belongs to this window as long as it lives, also when the machine was saved in between. No other window gets it. */
	mark: string;
	title: string;
	icon: Icon | null;
}

/** A desktop entry: a program that the user can start. */
export interface AppEntry {
	/** Of its file. */
	name: string;
	label: string;
	/** The WM_CLASS of its windows, if the entry says so. */
	kind: string;
	command: string;
	/** The kinds of files that it opens. */
	types: readonly string[];
}

/** A program with a browser window of its own. */
export interface Shown {
	readonly window: number;
	readonly display: DisplayId;
	/** The size of its browser window, in pixels of the guest. null: not known yet. */
	readonly size: { width: number; height: number } | null;
	/** What its pane says. */
	out(m: FromPane): void;
	/** Another pane takes the place of the last one: tell it all, and give it the pictures from this port or from a new one. */
	renew(pictures?: MessagePort | null): void;
	/** The program goes back to the desktop. */
	close(): void;
}

export interface ShowOptions {
	/** What the pane must know. */
	take: (m: ToPane) => void;
	/** The pictures of its display come from this port (pane-port.ts): a new one after each new worker of the machine. */
	pictures: (port: MessagePort) => void;
	/** The program fills its display from now on. */
	placed: () => void;
	/** The program closed this window, or there is no room for its display. */
	gone: (why: "closed" | "full") => void;
}

const text = new TextDecoder();
/** The guest names all of this: so many characters, and pixels of a side, at most. */
const TITLE = 200, SIDE = 4096, ICON = 256, WINDOWS = 128;
/** The programs count only displays that have something plugged in. What size it says is of no use: the agent makes its own modes. */
const PLUGGED = { width: 1024, height: 768, dpi: 96 };
/** The agent answers a question in this time, or nobody waits for it any more. */
const ANSWER_MS = 15_000;

export class Programs extends EventTarget {
	readonly view: DesktopView;
	/** The guest has told all of its windows. */
	ready = false;
	#windows = new Map<number, ProgramWindow>();
	/** Those that the guest named since its last connection. */
	#named = new Set<number>();
	#shown = new Map<DisplayId, Shown & { o: ShowOptions }>();
	/** How many displays the guest can have, with the first one. */
	#displays = 0;
	#nextQuery = 0;
	#list: { id: string; entries: AppEntry[]; promise: Promise<readonly AppEntry[]>; finish(all: readonly AppEntry[]): void } | null = null;
	#picturesPending = new Map<string, { id: string; promise: Promise<Blob | null>; finish(b: Blob | null): void }>();
	#stop = new AbortController();

	constructor(view: DesktopView) {
		super();
		this.view = view;
		const { signal } = this.#stop;
		view.addEventListener("windows", (e) => this.#told((e as CustomEvent<Uint8Array<ArrayBuffer>>).detail), { signal });
		view.addEventListener("agent", () => {
			this.ready = false;
			this.#cancelQueries();
		}, { signal });
		view.addEventListener("agent-up", () => this.#watch(), { signal });
		view.addEventListener("connected", () => {
			for (const s of this.#shown.values()) this.#pictures(s);
		}, { signal });
		if (view.agent.up) this.#watch();
	}

	/** All windows, also the dialogs. */
	get windows(): readonly ProgramWindow[] {
		return [...this.#windows.values()];
	}

	/** Displays that are still free. */
	get free(): number {
		return Math.max(0, this.#displays - 1 - this.#shown.size);
	}

	/** Resolves when the guest has told its windows: with false when it has no displays for them, or does not answer. */
	async whenReady(ms = 30_000): Promise<boolean> {
		if (this.ready) return true;
		if (!await this.view.agent.whenUp(ms) || !this.view.agent.can.has("displays")) return false;
		return new Promise((done) => {
			const off = new AbortController(), end = () => {
				clearTimeout(timer);
				off.abort();
				done(this.ready);
			}, timer = setTimeout(end, ms);
			this.addEventListener("ready", end, { signal: off.signal });
			if (this.ready) end();
		});
	}

	find(id: number): ProgramWindow | undefined {
		return this.#windows.get(id);
	}

	#watch(): void {
		this.#named.clear();
		this.view.agent.windows("watch");
	}

	#change(id: number, what: "window" | "icon" | "gone"): void {
		this.dispatchEvent(new CustomEvent("change", { detail: { id, what } }));
	}

	#told(d: Uint8Array<ArrayBuffer>): void {
		const end = d.indexOf(10), line = text.decode(end < 0 ? d : d.subarray(0, end)).split(" "), rest = end < 0 ? d.subarray(0, 0) : d.subarray(end + 1);
		const n = line.slice(1).map(Number), [id = 0] = n;
		switch (line[0]) {
			case "displays":
				this.#displays = Math.min(16, id || 0);
				return;
			case "all": {
				// Windows that closed while no page was there.
				for (const old of [...this.#windows.keys()]) if (!this.#named.has(old)) this.#gone(old);
				this.ready = true;
				for (const s of this.#shown.values()) this.#put(s);
				return void this.dispatchEvent(new CustomEvent("ready"));
			}
			case "window": return this.#window(line, rest);
			case "icon": return this.#icon(id, n[1] ?? 0, n[2] ?? 0, rest);
			case "gone": return this.#gone(id);
			case "placed": return this.#shown.get(id)?.o.placed();
			case "full": return this.#end(id, "full");
			case "wish": return void this.dispatchEvent(new CustomEvent("wish", { detail: id }));
			case "app": {
				const [label = "", kind = "", command = "", types = ""] = text.decode(rest).split("\n");
				const list = this.#list;
				if (list && line[2] === list.id && list.entries.length < 500) list.entries.push({ name: line[1] ?? "", label: cleanTitle(label), kind, command, types: types.split(";").filter(Boolean) });
				return;
			}
			case "apps": {
				const list = this.#list;
				if (list && line[1] === list.id) list.finish(list.entries.sort((a, b) => a.label.localeCompare(b.label)));
				return;
			}
			case "picture":
			case "none": {
				const query = this.#picturesPending.get(line[1] ?? "");
				if (query && line[2] === query.id) query.finish(line[0] === "none" ? null : new Blob([rest], { type: line[3] === "svg" ? "image/svg+xml" : "image/png" }));
				return;
			}
			case "display": {
				// A program has a display and no browser window: the page that showed it is gone.
				const [display = 0, width = 0, , window = 0] = n;
				if (width && window && !this.#shown.has(display)) this.dispatchEvent(new CustomEvent("alone", { detail: { display, window } }));
			}
		}
	}

	#cancelQueries(): void {
		this.#list?.finish([]);
		for (const q of this.#picturesPending.values()) q.finish(null);
	}

	/** The programs that the user can start now. Ignore late replies from an earlier request. */
	apps(): Promise<readonly AppEntry[]> {
		if (this.#list) return this.#list.promise;
		const { promise, resolve } = Promise.withResolvers<readonly AppEntry[]>();
		const id = String(++this.#nextQuery);
		const finish = (all: readonly AppEntry[]) => {
			clearTimeout(timer);
			this.#list = null;
			resolve(all);
		};
		const timer = setTimeout(() => finish([]), ANSWER_MS);
		this.#list = { id, entries: [], promise, finish };
		if (!this.view.agent.windows(`apps ${id}`)) finish([]);
		return promise;
	}

	/** The picture file of a program, or null. */
	picture(name: string): Promise<Blob | null> {
		const pending = this.#picturesPending.get(name);
		if (pending) return pending.promise;
		const { promise, resolve } = Promise.withResolvers<Blob | null>();
		const id = String(++this.#nextQuery);
		const finish = (b: Blob | null) => {
			clearTimeout(timer);
			this.#picturesPending.delete(name);
			resolve(b);
		};
		const timer = setTimeout(() => finish(null), ANSWER_MS);
		this.#picturesPending.set(name, { id, promise, finish });
		if (!this.view.agent.windows(`icon ${name} ${id}`)) finish(null);
		return promise;
	}

	/** Start a program in the unit bunix-app-TOKEN. False: the agent does not answer now. */
	run(name: string, token: string): boolean {
		return this.view.agent.windows(`run ${name} ${token}`);
	}

	#window(line: string[], rest: Uint8Array): void {
		const [, id = 0, parent = 0, display = 0, width = 0, height = 0] = line.map(Number), flags = line[6] ?? "-", pid = Number(line[7]) || 0;
		if (!Number.isInteger(id) || id <= 0 || !(width > 0 && width <= 32767 && height > 0 && height <= 32767)) return;
		const words = text.decode(rest), at = words.indexOf("\n"), old = this.#windows.get(id);
		if (!old && this.#windows.size >= WINDOWS) return;
		this.#named.add(id);
		this.#windows.set(id, {
			id, parent, display, width, height, dialog: flags.includes("d"), full: flags.includes("f"), pid, unit: line[8] === "-" ? "" : line[8] ?? "",
			mark: /^[0-9a-f]{16}$/.test(line[9] ?? "") ? line[9]! : "", kind: words.slice(0, Math.max(0, at)).slice(0, 80), title: cleanTitle(words.slice(at + 1)), icon: old?.icon ?? null,
		});
		this.#change(id, "window");
	}

	#icon(id: number, width: number, height: number, d: Uint8Array): void {
		const w = this.#windows.get(id);
		if (!w || !(width > 0 && width <= ICON && height > 0 && height <= ICON) || d.length !== width * height * 4) return;
		const rgba = new Uint8ClampedArray(d);
		for (let i = 0; i < rgba.length; i += 4) [rgba[i], rgba[i + 2]] = [rgba[i + 2]!, rgba[i]!];
		w.icon = { width, height, rgba };
		this.#change(id, "icon");
	}

	#gone(id: number): void {
		if (!this.#windows.delete(id)) return;
		this.#change(id, "gone");
		for (const s of [...this.#shown.values()]) if (s.window === id) this.#end(s.display, "closed");
	}

	#end(display: DisplayId, why: "closed" | "full"): void {
		const s = this.#shown.get(display);
		if (!s) return;
		s.close();
		s.o.gone(why);
	}

	/** Give this window a display of its own. null: all displays are in use, or the guest cannot do it. */
	show(id: number, o: ShowOptions, had?: DisplayId): Shown | null {
		const w = this.#windows.get(id);
		if (!w || !this.view.agent.can.has("displays")) return null;
		let display = had && !this.#shown.has(had) ? had : 0;
		for (let n = 1; !display && n < this.#displays; n++) if (!this.#shown.has(n)) display = n;
		if (!display) return null;
		const joined = this.view.join(display, o.take);
		const s = {
			window: id, display, o, size: null as Shown["size"],
			out: (m: FromPane) => {
				if (m.t !== "size") return joined.out(m);
				if (!(m.width > 0 && m.width <= SIDE && m.height > 0 && m.height <= SIDE)) return;
				const first = !s.size;
				s.size = { width: Math.floor(m.width), height: Math.floor(m.height) };
				if (first) this.#put(s);
				else this.view.agent.windows(`size ${display} ${s.size.width} ${s.size.height}`);
			},
			renew: (port: MessagePort | null = null) => {
				if (this.#shown.get(display) !== s) return;
				this.view.tell(display);
				// The answer is "placed", also when nothing changes.
				this.#put(s);
				if (port) o.pictures(port);
				else this.#pictures(s);
			},
			close: () => {
				if (this.#shown.get(display) !== s) return;
				this.#shown.delete(display);
				joined.leave();
				this.view.agent.windows(`take ${display}`);
			},
		};
		// All at once: each change makes X look at all displays again.
		if (!this.#shown.size) for (let n = 1; n < this.#displays; n++) this.view.setDisplay(n, PLUGGED);
		this.#shown.set(display, s);
		this.#pictures(s);
		return s;
	}

	#put({ window, display, size }: Shown): void {
		if (size && this.#windows.has(window)) this.view.agent.windows(`put ${display} ${window} ${size.width} ${size.height}`);
	}

	#pictures(s: { display: DisplayId; o: ShowOptions }): void {
		const c = new MessageChannel();
		this.view.showDisplay(s.display, c.port2);
		s.o.pictures(c.port1);
	}

	/** The X server has ended, and all windows with it. */
	ended(): void {
		this.#cancelQueries();
		this.ready = false;
		for (const id of [...this.#windows.keys()]) this.#gone(id);
	}

	/** Ask the program to close this window: it can ask the user to save first. */
	close(id: number): void {
		this.view.agent.windows(`close ${id}`);
	}

	/** A display without a browser window goes off, and its program is on the desktop again. */
	take(display: DisplayId): void {
		if (!this.#shown.has(display)) this.view.agent.windows(`take ${display}`);
	}

	end(): void {
		this.#cancelQueries();
		this.#stop.abort();
		for (const s of [...this.#shown.values()]) s.close();
	}
}

/** The program chose it: no control characters, and nothing that turns the text around. */
export function cleanTitle(s: string): string {
	return [...s.slice(0, 4 * TITLE).replace(/[\p{Cc}\p{Cs}\p{Bidi_Control}\u2028\u2029]/gu, "").trim()].slice(0, TITLE).join("").trim();
}
