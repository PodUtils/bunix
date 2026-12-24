// SPDX-License-Identifier: 0BSD
// The programs of the guest as the page knows them (app/src/windows/desktop.ts):
// each window is a surface that a browser window can show, and each desktop
// entry is a program that can start.

import type { AppInfo, ShownSurface, Surface, WindowDesktop } from "../../app/src/windows/desktop.ts";
import { key, type Icon, type SurfaceInfo } from "../../app/src/windows/data.ts";
import type { FromMount, ToMount } from "./mount.ts";
import type { Note } from "./panel.ts";
import type { AppEntry, ProgramWindow, Programs, Shown } from "./programs.ts";

/** A program needs this long for its first window on a slow PC. */
const START_MS = 240_000;
/** A new window comes this soon after the user did something in the first one. */
const USE_MS = 8000;
/** So long can windows that the machine remembers wait for their browser window, before they go to the desktop. */
const ALONE_MS = 15_000;

export class Surfaces implements WindowDesktop {
	readonly module = "pane.js";
	readonly #programs: Programs;
	readonly #all = new Map<number, OneSurface>();
	/** Programs that this page started, by the unit that they run in. */
	readonly #started = new Map<string, string>();
	readonly #waiting = new Set<{ app: string; unit: string; since: Set<number>; done: (s: Surface | null) => void }>();
	readonly #listeners = new Set<() => void>();
	readonly #alone = new Map<number, ReturnType<typeof setTimeout>>();
	readonly #stop = new AbortController();
	#apps: readonly AppEntry[] = [];
	/** The user wants a window of the desktop in a browser window of its own (the menu of the desktop). */
	onWish: ((s: Surface) => void) | null = null;

	constructor(programs: Programs) {
		this.#programs = programs;
		const { signal } = this.#stop;
		programs.addEventListener("change", (e) => {
			const { id, what } = (e as CustomEvent<{ id: number; what: "window" | "icon" | "gone" }>).detail;
			this.#change(id, what);
		}, { signal });
		programs.addEventListener("alone", (e) => {
			const { display } = (e as CustomEvent<{ display: number }>).detail;
			clearTimeout(this.#alone.get(display));
			this.#alone.set(display, setTimeout(() => programs.take(display), ALONE_MS));
		}, { signal });
		programs.addEventListener("wish", (e) => {
			const s = this.#all.get((e as CustomEvent<number>).detail);
			if (s) this.onWish?.(s);
		}, { signal });
		for (const w of programs.windows) this.#change(w.id, "window");
	}

	/** For the tests. */
	get programs(): Programs {
		return this.#programs;
	}

	#change(id: number, what: "window" | "icon" | "gone"): void {
		const w = this.#programs.find(id), had = this.#all.get(id);
		if (what === "gone" || !w || (had && had.instance !== w.mark)) {
			this.#all.delete(id);
			had?.end();
		}
		if (w && !this.#all.has(id) && (!w.dialog || this.#larger(w))) {
			const s = new OneSurface(this.#programs, id, w.mark, () => this.app(w));
			this.#all.set(id, s);
			this.#came(s, w);
		} else if (w && had) had.changed();
		for (const fn of this.#listeners) fn();
	}

	/** The browser window that has the program of this dialog, or null. */
	#above(w: ProgramWindow): OneSurface | null {
		for (let at: ProgramWindow | undefined = w, i = 0; at?.parent && i < 8; i++) {
			at = this.#programs.find(at.parent);
			const s = at && this.#all.get(at.id);
			if (s?.shown) return s;
		}
		return null;
	}

	/** A dialog that has no room in the browser window of its program gets one of its own, if the browser allows it. */
	#larger(w: ProgramWindow): boolean {
		const size = this.#above(w)?.shown?.size;
		return !!size && (w.width > size.width || w.height > size.height);
	}

	/** The desktop entry of a window: the one that started it, or the one with its name. */
	app(w: ProgramWindow): string {
		const parent = w.parent && this.#programs.find(w.parent);
		if (parent) return this.app(parent);
		const started = this.#started.get(w.unit), kind = w.kind.toLowerCase();
		if (started) return started;
		const entry = this.#apps.find((a) => a.kind.toLowerCase() === kind) ?? this.#apps.find((a) => a.name.toLowerCase() === kind) ?? this.#apps.find((a) => a.command.toLowerCase() === kind);
		return entry?.name ?? (kind.replace(/[^a-z0-9_.-]+/g, "-").replace(/^[.-]+/, "").slice(0, 64) || "program");
	}

	#came(s: OneSurface, w: ProgramWindow): void {
		// A program that runs already can open the window in place of the new process: then its name says it.
		const pending = [...this.#waiting].filter((x) => !x.since.has(w.id));
		let match = pending.find((x) => x.unit === w.unit);
		if (!match && pending.length) {
			const name = this.app(w), same = pending.filter((x) => x.app === name);
			if (same.length === 1) match = same[0];
		}
		if (match) {
			this.#waiting.delete(match);
			return match.done(s);
		}
		if (!this.#programs.ready) return;
		// Another window of a program that is in a browser window: the user gets it there too.
		const near = w.dialog ? this.#above(w) : [...this.#all.values()].filter((o) => o !== s && o.shown && o.same(w) && performance.now() - o.used < USE_MS).sort((a, b) => b.used - a.used)[0];
		near?.another(s);
	}

	/** Say something to the user in the window that they have before them. null: that is the desktop. */
	note(n: Note): { remove(): void } | null {
		const { front } = this.#programs.view;
		return (front && [...this.#all.values()].find((s) => s.shown?.display === front)?.note(n)) || null;
	}

	async ready(): Promise<boolean> {
		return await this.#programs.whenReady() && (this.#apps.length > 0 || (await this.apps()).length >= 0);
	}

	list(): readonly Surface[] {
		return [...this.#all.values()];
	}

	watch(change: () => void): () => void {
		this.#listeners.add(change);
		return () => this.#listeners.delete(change);
	}

	async apps(): Promise<readonly AppInfo[]> {
		const all = this.#apps = (await this.#programs.apps()).filter((a) => key(a.name));
		for (const s of this.#all.values()) s.changed();
		return all.map((a) => ({ id: a.name, name: a.label, types: a.types, icon: () => this.icon(a.name) }));
	}

	async icon(app: string): Promise<Icon | null> {
		const file = await this.#programs.picture(app);
		return file && await pixels(file).catch(() => null);
	}

	async openApp(app: string): Promise<Surface | null> {
		if (!this.#apps.length) await this.apps();
		if (!this.#apps.some((a) => a.name === app)) return null;
		const token = crypto.randomUUID().slice(0, 13), unit = `bunix-app-${token}.service`;
		this.#started.set(unit, app);
		return new Promise((done) => {
			const x = { app, unit, since: new Set(this.#programs.windows.map((w) => w.id)), done: (s: Surface | null) => { clearTimeout(timer); done(s); } };
			const timer = setTimeout(() => this.#waiting.delete(x) && done(null), START_MS);
			this.#waiting.add(x);
			if (!this.#programs.run(app, token)) {
				this.#waiting.delete(x);
				x.done(null);
			}
		});
	}

	close(): void {
		this.#stop.abort();
		for (const x of this.#waiting) x.done(null);
		this.#waiting.clear();
		for (const t of this.#alone.values()) clearTimeout(t);
		for (const s of this.#all.values()) s.end();
		this.#all.clear();
	}
}

class OneSurface implements Surface {
	readonly instance: string;
	readonly #programs: Programs;
	readonly #id: number;
	readonly #app: () => string;
	readonly #watchers = new Set<Parameters<Surface["watch"]>[0]>();
	shown: Shown | null = null;
	#post: ((m: ToMount) => void) | null = null;
	#notes = new Map<number, Note>();
	#noted = 0;
	/** When the user did something in its browser window. */
	used = -Infinity;
	#last: ProgramWindow;

	constructor(programs: Programs, id: number, instance: string, app: () => string) {
		this.#programs = programs;
		this.#id = id;
		this.instance = instance;
		this.#app = app;
		this.#last = programs.find(id)!;
	}

	/** Whether this window is of the same program: of one process, or of processes that one start made. Programs from the menu of the desktop share the unit of the window manager. */
	same(w: ProgramWindow): boolean {
		return this.#last.pid === w.pid || (/^(run-|bunix-app-)/.test(w.unit) && this.#last.unit === w.unit);
	}

	info(): SurfaceInfo {
		const w = this.#last = this.#programs.find(this.#id) ?? this.#last;
		return { id: `x${this.#id.toString(16)}`, app: this.#app(), title: w.title, width: w.width, height: w.height, icon: w.icon && { width: w.icon.width, height: w.icon.height, rgba: new Uint8Array(w.icon.rgba) } };
	}

	watch(change: Parameters<Surface["watch"]>[0]): () => void {
		this.#watchers.add(change);
		return () => this.#watchers.delete(change);
	}

	#tell(...m: Parameters<Parameters<Surface["watch"]>[0]>): void {
		for (const fn of [...this.#watchers]) fn(...m);
	}

	note(n: Note): { remove(): void } | null {
		const post = this.#post, id = ++this.#noted;
		if (!post) return null;
		if (n.answer) this.#notes.set(id, n);
		post({ t: "note", id, text: n.text, yes: n.yes ?? "", no: n.no ?? "" });
		return { remove: () => void (this.#notes.delete(id) && post({ t: "note", id, text: "", yes: "", no: "" })) };
	}

	changed(): void {
		this.#tell("metadata");
	}

	another(s: Surface): void {
		this.#tell("another", s);
	}

	end(): void {
		this.shown = null;
		this.#tell("ended");
		this.#watchers.clear();
	}

	show(): ShownSurface | null {
		let port: MessagePort | null = null, pictures: MessagePort | null = null;
		const post = (m: ToMount, transfer: Transferable[] = []) => port?.postMessage(m, transfer);
		const had = this.#programs.find(this.#id)?.display;
		const s = this.#programs.show(this.#id, {
			take: (m) => post({ t: "pane", m }),
			pictures: (p) => {
				if (port) post({ t: "pictures", port: p }, [p]);
				else pictures = p;
			},
			placed: () => post({ t: "placed" }),
			gone: (why) => {
				this.shown = null;
				if (why === "full") this.#tell("full");
			},
		}, had);
		if (!s) return null;
		this.shown = s;
		return {
			port: () => {
				const again = !!port, c = new MessageChannel();
				port?.close();
				port = c.port1;
				this.#post = post;
				port.onmessage = ({ data }: MessageEvent<FromMount>) => {
					if (data.t === "answer") {
						const n = this.#notes.get(data.id);
						this.#notes.delete(data.id);
						return n?.answer?.(data.yes);
					}
					if (data.t === "input" && data.use) this.used = performance.now();
					s.out(data);
				};
				post({ t: "start", display: s.display });
				// Another window shows it now: it needs the facts, and a way for the pictures of its own.
				if (again) s.renew();
				else {
					s.renew(pictures);
					pictures = null;
				}
				return c.port2;
			},
			close: () => {
				port?.close();
				port = this.#post = null;
				if (this.shown === s) this.shown = null;
				s.close();
			},
		};
	}

	requestClose(): void {
		this.#programs.close(this.#id);
	}
}

/** Draw a picture file of the guest in at most 256 x 256 pixels. An SVG in an <img> runs no script and loads nothing. */
async function pixels(file: Blob): Promise<Icon | null> {
	const url = URL.createObjectURL(file), img = new Image();
	try {
		img.src = url;
		await img.decode();
		const w = img.naturalWidth || 256, h = img.naturalHeight || 256, k = file.type === "image/svg+xml" ? 256 / Math.max(w, h) : Math.min(1, 256 / Math.max(w, h));
		const width = Math.max(1, Math.round(w * k)), height = Math.max(1, Math.round(h * k)), ctx = new OffscreenCanvas(width, height).getContext("2d")!;
		ctx.imageSmoothingQuality = "high";
		ctx.drawImage(img, 0, 0, width, height);
		return { width, height, rgba: new Uint8Array(ctx.getImageData(0, 0, width, height).data) };
	} finally {
		URL.revokeObjectURL(url);
	}
}
