// SPDX-License-Identifier: 0BSD
// The place for a desktop beside the terminal. The desktop is a part of its
// own: a release that has it names its module, and only then the
// page shows the button "Start desktop". The page loads the module at the
// first click. A visit that ended in the desktop comes back to it.

import type { App } from "./main.ts";
import { contentPath, part } from "./release.ts";
import type { Session } from "./session.ts";
import { getNote, setNote, type Notes } from "./store.ts";
import { ask, el, notice } from "./ui.ts";
import { words } from "./words.ts";

/** What the module exports as its default. */
export interface DesktopPart {
	/** Show the desktop in `box`, and start in the guest what is not running yet. */
	start(host: DesktopHost): Promise<void>;
	/** The user sees the terminal, or the desktop again. */
	show(visible: boolean): void;
	/** The machine ended. The part drops all that belongs to it. */
	stop(): void;
}

export interface DesktopHost {
	/** An empty element with the size of the page. The part owns its content. */
	box: HTMLElement;
	/** The session, with the machine and its events. */
	session: Session;
	/** What the user typed into the empty place before the part was there. */
	early: readonly KeyboardEvent[];
}

type Seen = Notes["seen"][string];
// The desktop owns this optional field of the machine record.
declare module "./machines.ts" {
	interface MachineRecord {
		desktopView?: boolean;
	}
}

function lastView(s: Session): Seen | undefined {
	if (s.record.desktopView === false) return;
	return getNote("seen")[s.record.id] ?? (s.record.desktopView ? { misses: 0 } : undefined);
}

/** A reload can happen in the same frame as the first attempt. Update the count before showing the desktop. */
function noteAttempt(s: Session, seen: Seen | null): void {
	const { [s.record.id]: _, ...rest } = getNote("seen");
	if (seen) rest[s.record.id] = seen;
	setNote("seen", Object.fromEntries(Object.entries(rest).slice(-20)));
}

/** After so many visits in a row in which the desktop did not get there, the page leaves it to the user. */
const TRIES = 2;
/** An empty place for longer than this needs words. */
const LATE_MS = 700;

export class DesktopSlot {
	readonly #app: App;
	#part: DesktopPart | null = null;
	/** The place of that module: a machine with another release has another one. */
	#from = "";
	#running = false;
	#visible = false;
	#choice = 0;
	#pending: boolean | null = null;
	/** A start that runs: a second click does not make another one. */
	#starting: Promise<void> | null = null;
	/** The session that this listens to. */
	#heard: Session | null = null;
	/** Counts the starts of Linux: what an earlier one leaves behind says nothing about this one. */
	#turn = 0;

	constructor(app: App) {
		this.#app = app;
		el("m-desktop").onclick = () => void this.#click();
	}

	/** A new machine, or a new start of it: the desktop of the old one is gone. The page shows the terminal after this call. */
	reset(): void {
		const s = this.#app.session;
		this.#turn++;
		this.#choice++;
		this.#pending = null;
		if (this.#running) this.#part?.stop();
		this.#running = false;
		this.#show(false);
		el("m-desktop").hidden = !s?.system.desktop || s.without.length > 0;
		if (!s) return;
		if (this.#heard !== s) (this.#heard = s).addEventListener("off", (e) => this.#off(s, (e as CustomEvent<string>).detail));
		if (el("m-desktop").hidden) return;
		// Who types already is in the terminal, and stays there. The page gives these keys to the shell after this call.
		if (el("typed").textContent) {
			if (lastView(s)) void this.#remember(s, null);
			return;
		}
		queueMicrotask(() => void this.#back(s));
	}

	/** The user goes to the other one, and the next visit begins there. Also in the middle of a start: nobody has to wait in front of a desktop that does not come. */
	async #click(): Promise<void> {
		const s = this.#app.session, turn = this.#turn;
		if (!s || !s.system.desktop) return;
		if (s.memoryMiB < s.system.desktop.memoryMiB) {
			await this.#start().catch((e: Error) => this.#failed(turn, e));
			return;
		}
		const choice = ++this.#choice, visible = !(this.#pending ?? this.#visible);
		this.#pending = visible;
		// Once the other view appears, a browser kill must keep that choice.
		await this.#remember(s, visible ? { misses: 0 } : null);
		if (choice !== this.#choice || turn !== this.#turn) return;
		this.#pending = null;
		if (this.#running || this.#starting || !visible) this.#show(visible);
		else await this.#start().catch((e: Error) => this.#failed(turn, e));
	}

	/** The last visit ended in the desktop: open it. When it does not come, the user has the terminal. */
	async #back(s: Session): Promise<void> {
		const turn = this.#turn, was = lastView(s), d = s.system.desktop;
		if (!was || !d || s.memoryMiB < d.memoryMiB) return;
		if (was.misses >= TRIES) {
			this.#app.note("desktop: it did not open in the last visits, so this one begins in the terminal");
			// A reload can interrupt the write. Keep the count until the user chooses a view.
			return this.#saveView(s, false);
		}
		// The visit ended before anything was saved, and nobody had turned Linux off.
		if (s.how === "booted" && s.why?.code === "snapshot-none" && !was.off) notice("cold", words.cold);
		const misses = was.misses + 1;
		noteAttempt(s, { misses });
		if (getNote("seen")[s.record.id]?.misses !== misses) {
			this.#app.note("desktop: cannot count automatic starts, so this visit begins in the terminal");
			return;
		}
		// Now, before the browser paints: the terminal does not flash up.
		this.#show(true);
		try {
			// A start for the Linux before this one ends first.
			await this.#starting?.catch(() => {});
			// The user can go to the terminal at any time.
			if (turn !== this.#turn || !this.#visible) return;
			await this.#start();
		} catch (e) {
			return this.#failed(turn, e as Error);
		}
		if (turn === this.#turn && this.#visible && this.#pending === null) noteAttempt(s, { misses: 0 });
	}

	#failed(turn: number, e: Error): void {
		this.#app.note(`desktop: ${e.message}`);
		// Linux started again in the meantime: the page shows that one now.
		if (turn !== this.#turn) return;
		notice("desktop", words.desktopFailed);
		this.#show(false);
		if (this.#app.session) void this.#remember(this.#app.session, null);
	}

	/** Linux ended. After a fault the next start shows the terminal: the desktop can be what makes the fault. */
	#off(s: Session, why: string): void {
		if (this.#app.session !== s) return;
		const desktop = this.#pending ?? this.#visible;
		this.#turn++;
		this.#pending = null;
		if (desktop || lastView(s)) void this.#remember(s, desktop && why !== "guest-fault" ? { misses: 0, off: true } : null);
	}

	#remember(s: Session, seen: Seen | null): Promise<void> {
		noteAttempt(s, seen);
		return this.#saveView(s, seen !== null);
	}

	async #saveView(s: Session, desktopView: boolean): Promise<void> {
		try {
			await s.set({ desktopView });
		} catch (error) {
			if (this.#app.session !== s) return;
			this.#app.note(`desktop: cannot save the view: ${String(error)}`);
			notice("desktop-view", "The browser could not save this view for your next visit.");
		}
	}

	#show(v: boolean): void {
		this.#visible = v;
		el("desktop").hidden = !v;
		el("term").hidden = v;
		el("m-desktop").textContent = v ? "Terminal" : this.#running ? "Desktop" : "Start desktop";
		if (this.#running) this.#part?.show(v);
		if (!v) this.#app.screen?.focus();
	}

	#start(): Promise<void> {
		return this.#starting ??= this.#open().finally(() => { this.#starting = null; });
	}

	async #open(): Promise<void> {
		const session = this.#app.session, d = session?.system.desktop, turn = this.#turn, box = el("desktop");
		if (!d || !session) return;
		if (session.memoryMiB < d.memoryMiB) {
			if (await ask("The desktop needs more memory", `It needs ${d.memoryMiB} MB, and your Linux has ${session.memoryMiB} MB. To get more, your Linux has to restart. Your open programs will close, and your files stay.`, "Choose memory")) await this.#app.menu.memory(d.memoryMiB);
			return;
		}
		box.replaceChildren();
		this.#show(true);
		// The place takes the keys until the part does: the terminal is gone, and nothing that is typed gets lost.
		const early: KeyboardEvent[] = [], off = new AbortController(), take = (e: KeyboardEvent) => {
			early.push(e);
			if (!e.ctrlKey && !e.metaKey && !e.altKey) e.preventDefault();
		};
		for (const type of ["keydown", "keyup"] as const) box.addEventListener(type, take, { signal: off.signal });
		box.tabIndex = -1;
		box.focus({ preventScroll: true });
		const from = contentPath(d.part, d.module);
		if (this.#from !== from) {
			// Its files are here already, so this takes a moment. If not, the user reads why the place is empty.
			const late = setTimeout(() => box.append("The page loads the desktop."), LATE_MS);
			try {
				// The service worker gives the kept copy, whose hash was compared.
				await this.#app.content.keep(part(session.release, d.part));
				this.#part = (await import(new URL(from, this.#app.page).href) as { default: DesktopPart }).default;
				this.#from = from;
			} catch (e) {
				off.abort();
				throw e;
			} finally {
				clearTimeout(late);
			}
			if (turn !== this.#turn) return off.abort();
		}
		off.abort();
		box.removeAttribute("tabindex");
		this.#running = true;
		// The user can have gone to the terminal meanwhile.
		this.#show(this.#visible);
		try {
			await this.#part!.start({ box, session, early });
		} catch (e) {
			if (turn === this.#turn) this.#running = false;
			throw e;
		}
	}
}
