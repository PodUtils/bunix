// SPDX-License-Identifier: 0BSD
// The immersive mode: the page fills the screen without its bars, and each
// key that the browser can give goes to Linux, in the terminal and on the
// desktop. The whole document is in full screen, not only the picture, so
// that notices and questions stay visible.
//
// The browser gives the keys of the system (Esc, Alt+Tab, the Windows key,
// Ctrl+W) only to a page in full screen, by navigator.keyboard.lock(), and a
// newer Chromium asks the user first. Without them the rest works, and the
// page says which keys stay with the PC. The user leaves with a shortcut, or
// in the way of the browser: hold Esc. A short Esc goes to Linux.

import type { App } from "./main.ts";
import { GUEST_SHORTCUTS, isShortcut, sendDesktopShortcut, SHORTCUTS } from "./shortcuts.ts";
import { getNote, setNote } from "./store.ts";
import { dialog, dropNotice, el, notice, type View } from "./ui.ts";
import { words } from "./words.ts";

/** Linux is there, or on its way. */
const STAYS: View[] = ["wait", "steps", "machine"];
const HINT_MS = 3000;
const WINDOWS_KEYS = "Windows keeps Ctrl+Alt+Del and can take Print Screen or Alt+Space. Use Send keys for shortcuts or text, or paste with Ctrl+V.";

/** Window management of Chromium: all screens of the PC, after a question to the user. */
interface OneScreen extends Screen { label: string; isPrimary: boolean; left: number; top: number }
type Screens = { screens: OneScreen[]; currentScreen: OneScreen };
const details = () => (globalThis as { getScreenDetails?(): Promise<Screens> }).getScreenDetails?.();
/** The browser has no lasting number for a screen. */
const nameOf = (s: OneScreen): string => `${s.label}@${s.left},${s.top}`;

interface KeyboardApi { lock?(): Promise<void>; unlock?(): void }
const keyboard = (navigator as { keyboard?: KeyboardApi }).keyboard;

/** What the browser will do with a wish for all keys. A browser that does not know the question gives them. */
async function permission(name: string): Promise<PermissionState> {
	if (!navigator.permissions) return "prompt";
	return navigator.permissions.query({ name: name as PermissionName }).then((s) => s.state, () => "granted");
}

export class Immersive {
	readonly #app: App;
	#keys: "pc" | "asked" | "linux" = "pc";
	/** Counts the entries: an answer of the browser that comes late belongs to an old one. */
	#entry = 0;
	#attempt = 0;
	#displays: Screens | undefined;
	#screenRequest = 0;
	#chosen: string | null | undefined;
	#selectedShortcut?: string;

	get #screenName(): string | null {
		return this.#chosen === undefined ? getNote("screen") : this.#chosen;
	}
	/** The key of the shortcut, from its press to its release: Linux gets neither. */
	#held = "";
	#timer: ReturnType<typeof setTimeout> | undefined;

	constructor(app: App) {
		this.#app = app;
		const full = el("m-full");
		full.onclick = () => void this.toggle();
		if (navigator.platform.startsWith("Win")) {
			const note = document.createElement("span");
			note.id = "full-windows-keys";
			note.textContent = WINDOWS_KEYS;
			full.after(note);
			full.setAttribute("aria-describedby", note.id);
		}
		// Before the terminal and the desktop. Others at the window still see the event (leaving.ts).
		for (const type of ["keydown", "keyup"] as const) addEventListener(type, (e) => this.#key(e), true);
		document.addEventListener("fullscreenchange", () => this.#changed());
		this.#shortcut(this.shortcut);
	}

	/** The page is in this mode. */
	get on(): boolean {
		return document.fullscreenElement === document.documentElement;
	}

	/** The keys of the system come to the page. */
	get allKeys(): boolean {
		return this.on && this.#keys === "linux";
	}

	get shortcut(): string {
		const s = this.#selectedShortcut ?? getNote("full");
		return s && Object.hasOwn(SHORTCUTS, s) ? s : Object.keys(SHORTCUTS)[0]!;
	}

	#shortcut(name: string): void {
		const full = el("m-full");
		full.title = `Enter full screen. ${name} enters and leaves. If a character is missing, paste it with Ctrl+V.`;
		full.setAttribute("aria-keyshortcuts", name.replace("Ctrl", "Control"));
	}

	#key(e: KeyboardEvent): void {
		if (e.type === "keyup") {
			if (!this.#held || e.code !== this.#held) return;
			this.#held = "";
		} else if (e.repeat) {
			if (e.code !== this.#held) return;
		} else {
			// A release can go to another window. This is a fresh press.
			if (this.#held === e.code) this.#held = "";
			if (!isShortcut(e, this.shortcut) || (!this.on && (document.body.dataset.view !== "machine" || document.querySelector("dialog[open]")))) return;
			this.#held = e.code;
			void this.toggle();
		}
		e.preventDefault();
		e.stopPropagation();
	}

	/** Call this in the event of a click or a key: the browser wants one for full screen. */
	async toggle(): Promise<void> {
		const attempt = ++this.#attempt;
		if (this.on) return document.exitFullscreen();
		try {
			const chosen = this.#screenName;
			let displays = this.#displays;
			// The picker already has live screen objects. Keep the click that selected one.
			if (chosen && !displays && await permission("window-management") === "granted") displays = await details()?.catch(() => undefined);
			if (attempt !== this.#attempt) return;
			const screen = displays?.screens.find(s => nameOf(s) === chosen);
			await document.documentElement.requestFullscreen({ navigationUI: "hide", ...(screen && { screen }) } as FullscreenOptions);
			if (chosen) {
				// ScreenDetails changes after the native window moves.
				setTimeout(() => {
					if (!this.on || attempt !== this.#attempt || (displays && nameOf(displays.currentScreen) === chosen)) return;
					el("hint").prepend("The browser did not open the chosen screen. Leave full screen, move the window there, then enter full screen again. ");
				}, 1000);
			}
		} catch (e) {
			this.#app.note(`full screen: ${(e as Error).message}`);
			notice("full", words.full.no);
		}
	}

	/** The list of the screens, from the browser: it asks the user when `ask`. */
	async #screens(ask: boolean): Promise<void> {
		const request = ++this.#screenRequest;
		const mayList = ask || await permission("window-management") === "granted";
		const displays = mayList ? await details()?.catch(() => undefined) : undefined;
		if (request !== this.#screenRequest) return;
		this.#displays = displays;
		const list = el<HTMLSelectElement>("full-screen"), chosen = this.#screenName;
		const all = displays?.screens ?? [];
		list.replaceChildren(new Option(words.full.here, ""), ...all.map((s) => new Option(words.full.screen(s.label, s.width, s.height, s.isPrimary), nameOf(s), false, nameOf(s) === chosen)));
		list.disabled = !all.length;
		el("full-find").hidden = !!all.length;
		el("full-one").textContent = ask && !all.length ? words.full.oneScreen : "";
	}

	/** A machine that is off, or a fault: the page needs its frame again. */
	view(v: View): void {
		if (this.on && !STAYS.includes(v)) void document.exitFullscreen();
	}

	#changed(): void {
		const on = this.on, entry = ++this.#entry;
		document.body.toggleAttribute("data-full", on);
		this.#keys = "pc";
		this.#exitControl(on);
		if (el<HTMLDialogElement>("d-full").open) this.#fullButton();
		if (!on) {
			keyboard?.unlock?.();
			dropNotice("keys");
		} else void this.#lock(entry);
		// The button had the focus.
		if (document.body.dataset.view === "machine" && !document.querySelector("dialog[open]")) this.#app.desktop.focus();
	}

	async #lock(entry: number): Promise<void> {
		const name = this.shortcut, may = keyboard?.lock ? await permission("keyboard-lock") : "denied";
		if (entry !== this.#entry) return;
		let why = "";
		if (may !== "denied") {
			this.#keys = "asked";
			const explanation = document.createElement("span");
			if (may === "prompt") {
				explanation.textContent = "The browser is asking for keyboard access. ";
				el("hint").prepend(explanation);
			}
			try {
				await keyboard!.lock!();
				if (entry !== this.#entry) return void (this.on || keyboard!.unlock!());
				this.#keys = "linux";
				return;
			} catch (e) {
				why = (e as Error).message;
			} finally {
				explanation.remove();
			}
			if (entry !== this.#entry) return;
		}
		this.#keys = "pc";
		this.#app.note(`keyboard: ${why || (keyboard ? "refused" : "this browser cannot give the keys of the system")}`);
		notice("keys", words.full.fewer(name));
	}

	// A modal dialog makes every button outside it inert.
	#dialogExit = (event: Event): void => {
		if (event.target instanceof HTMLDialogElement) this.#modalExit(event.target);
	};

	#modalExit(d: HTMLDialogElement): void {
		if (d.id === "d-full" || !d.matches(":modal") || d.querySelector(":scope > [data-full-exit]")) return;
		const leave = this.#leaveButton();
		leave.dataset.fullExit = "";
		d.append(leave);
	}

	#leaveButton(): HTMLButtonElement {
		const leave = document.createElement("button");
		leave.type = "button";
		leave.textContent = "Leave full screen";
		leave.onclick = () => { if (this.on) void document.exitFullscreen(); };
		return leave;
	}

	#exitControl(on: boolean): void {
		clearTimeout(this.#timer);
		const hint = el("hint");
		hint.replaceChildren();
		hint.hidden = !on;
		if (!on) {
			document.removeEventListener("toggle", this.#dialogExit, true);
			for (const b of document.querySelectorAll("dialog > [data-full-exit]")) b.remove();
			return;
		}
		document.addEventListener("toggle", this.#dialogExit, true);
		for (const d of document.querySelectorAll<HTMLDialogElement>("dialog:modal")) this.#modalExit(d);
		const help = document.createElement("span"), leave = this.#leaveButton();
		help.id = "full-exit-help";
		leave.id = "full-exit";
		leave.style.pointerEvents = "auto";
		const send = document.createElement("button");
		send.type = "button";
		send.textContent = "Send keys";
		send.style.pointerEvents = "auto";
		send.onclick = () => this.settings();
		hint.append(help, leave, " ", send);
		this.#exitShortcut();
	}

	#exitShortcut(): void {
		const help = el("full-exit-help"), leave = el("full-exit");
		help.textContent = `Press ${this.shortcut} or hold Esc to leave. `;
		leave.title = help.textContent.trim();
		leave.setAttribute("aria-keyshortcuts", this.shortcut.replace("Ctrl", "Control"));
		clearTimeout(this.#timer);
		help.hidden = false;
		this.#timer = setTimeout(() => { help.hidden = true; }, HINT_MS);
	}

	#guestKeys(d: HTMLDialogElement): void {
		const desktop = !el("desktop").hidden, session = this.#app.session;
		let row = d.querySelector<HTMLElement>("#send-keys-row");
		if (!row) {
			row = document.createElement("p");
			row.id = "send-keys-row";
			el("full-go").parentElement!.before(row);
		}
		const label = document.createElement("label"), list = document.createElement("select"), send = document.createElement("button");
		label.textContent = "Shortcut to send to Linux ";
		list.id = "send-keys-list";
		for (const [name, chord] of GUEST_SHORTCUTS) {
			if (desktop || chord.terminal !== undefined) list.add(new Option(name, name));
		}
		label.append(list);
		send.textContent = "Send keys";
		send.type = "button";
		send.onclick = () => {
			const chord = GUEST_SHORTCUTS.get(list.value);
			if (!chord || document.body.dataset.view !== "machine") return;
			if (!session || session !== this.#app.session) {
				d.close();
				return notice("keys", "Select the Linux window, then send the shortcut again.");
			}
			d.close();
			this.#app.desktop.focus();
			if (el("desktop").hidden && !desktop && chord.terminal !== undefined) {
				this.#app.typed.input(chord.terminal);
			} else if (desktop && document.activeElement?.matches('#desktop [role="application"]')) {
				sendDesktopShortcut(document.activeElement, chord.codes);
			} else notice("keys", "Select the Linux window, then send the shortcut again.");
		};
		row.replaceChildren(label, " ", send);
		row.append(desktop
			? " If pointer capture is on and the pointer stays free, click the desktop. Ctrl+Alt+End frees it and opens settings. Choose Keyboard to change the Linux layout. In GTK apps, press Ctrl+Shift+U, type the Unicode number (for example, 4f60 for 你), then press Enter."
			: " For Print Screen or a Windows-key shortcut, use Send keys on the Linux desktop.");
	}

	/** Use a native field for a PC input method. Only the finished text goes to Linux. */
	#textEntry(d: HTMLDialogElement): void {
		const desktop = !el("desktop").hidden, session = this.#app.session;
		const row = document.createElement("div"), label = document.createElement("label");
		const field = document.createElement("textarea"), send = document.createElement("button");
		field.rows = 2;
		field.autocomplete = "off";
		field.spellcheck = false;
		label.textContent = "Text to send to Linux ";
		label.append(field);
		send.type = "button";
		send.textContent = "Send text";
		send.disabled = true;
		let composing = false;
		const update = () => { send.disabled = composing || !field.value; };
		field.addEventListener("compositionstart", () => { composing = true; update(); });
		field.addEventListener("compositionend", () => { composing = false; update(); });
		field.oninput = update;
		send.onclick = () => {
			if (composing || !field.value || !session || session !== this.#app.session || document.body.dataset.view !== "machine" || desktop === el("desktop").hidden) {
				return notice("keys", "Select the Linux window, then enter the text again.");
			}
			const text = field.value;
			d.close();
			this.#app.desktop.focus();
			if (!desktop && this.#app.screen) return this.#app.screen.term.paste(text);
			const target = document.activeElement;
			if (!target?.matches('#desktop [role="application"]')) return notice("keys", "Select the Linux window, then enter the text again.");
			const data = new DataTransfer();
			data.setData("text/plain", text);
			target.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
		};
		row.append(label, " ", send);
		row.id = "send-text-row";
		d.querySelector("#send-text-row")?.remove();
		el("send-keys-row").after(row);
		d.onclose = () => {
			// A close event can arrive after the next open.
			if (d.open) return;
			row.remove();
			d.onclose = null;
		};
	}

	#fullButton(): void {
		el("full-go").textContent = this.on ? "Leave full screen" : "Enter full screen";
	}

	settings(): void {
		const d = dialog("d-full"), list = el<HTMLSelectElement>("full-keys");
		this.#guestKeys(d);
		this.#textEntry(d);
		d.querySelector("p")!.textContent = navigator.platform.startsWith("Win") ? WINDOWS_KEYS : "Paste missing text with Ctrl+V.";
		list.replaceChildren(...Object.keys(SHORTCUTS).map((s) => new Option(s, s, false, s === this.shortcut)));
		list.onchange = () => {
			this.#selectedShortcut = list.value;
			setNote("full", list.value);
			this.#shortcut(list.value);
			if (this.on) this.#exitShortcut();
		};
		// Only a PC with several screens has this choice.
		el("full-screens").hidden = !(screen as { isExtended?: boolean }).isExtended;
		void this.#screens(false);
		el<HTMLSelectElement>("full-screen").onchange = e => {
			this.#chosen = (e.target as HTMLSelectElement).value || null;
			setNote("screen", this.#chosen);
		};
		el("full-find").onclick = () => void this.#screens(true);
		this.#fullButton();
		el("full-go").onclick = () => {
			d.close();
			void this.toggle();
		};
		d.showModal();
	}
}
