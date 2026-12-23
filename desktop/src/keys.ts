// SPDX-License-Identifier: 0BSD
// The keyboard: physical keys to Linux key codes, the AltGr key of Windows,
// and the layout of the user's keyboard as X11 names it.

/** Windows sends a left Ctrl with each AltGr, just before it. A Ctrl waits this many ms for the next key. */
const ALTGR_MS = 60;
const CTRL = 29;

export class Keyboard {
	#send: (code: number, down: boolean) => void;
	#codeOf: (code: string) => number | undefined;
	/** The browser runs on Windows. */
	#windows: boolean;
	/** A left Ctrl that was not sent yet. */
	#ctrl: ReturnType<typeof setTimeout> | null = null;
	/** The Ctrl of an AltGr is down, and the guest does not know it. */
	#hidden = false;

	/** `codeOf`: the Linux key code of KeyboardEvent.code. */
	constructor(send: (code: number, down: boolean) => void, codeOf: (code: string) => number | undefined, windows = navigator.platform.startsWith("Win")) {
		this.#send = send;
		this.#codeOf = codeOf;
		this.#windows = windows;
	}

	/** Returns whether the key goes to the guest. */
	event(e: Pick<KeyboardEvent, "code" | "key" | "repeat">, down: boolean): boolean {
		const code = this.#codeOf(e.code);
		if (code === undefined) return false;
		if (e.repeat) return true; // The guest repeats keys itself.
		if (this.#windows && e.code === "ControlLeft") {
			if (down) {
				this.#hidden = false;
				this.#ctrl = setTimeout(() => this.flush(), ALTGR_MS);
				return true;
			}
			if (this.#hidden) {
				this.#hidden = false;
				return true;
			}
		}
		// The browser names this key AltGraph only on a layout that has one. A right Alt with a Ctrl of the user keeps both.
		if (down && e.code === "AltRight" && e.key === "AltGraph" && this.#windows) {
			if (this.#ctrl) {
				clearTimeout(this.#ctrl);
				this.#ctrl = null;
			} else this.#send(CTRL, false); // It was sent already, because this event came late.
			this.#hidden = true;
		} else this.flush();
		this.#send(code, down);
		return true;
	}

	/** Forget a Ctrl that waits: it was for another connection. */
	cancel(): void {
		if (this.#ctrl) clearTimeout(this.#ctrl);
		this.#ctrl = null;
		this.#hidden = false;
	}

	/** Send a Ctrl that waited for an AltGr. */
	flush(): void {
		if (!this.#ctrl) return;
		clearTimeout(this.#ctrl);
		this.#ctrl = null;
		this.#send(CTRL, true);
	}
}

/** Keys that tell the layouts apart: Q, W, Y, Z, M, ;, ', [, -, 2, /, < (IntlBackslash), `. */
const SIGNS = ["KeyQ", "KeyW", "KeyY", "KeyZ", "KeyM", "Semicolon", "Quote", "BracketLeft", "Minus", "Digit2", "Slash", "IntlBackslash", "Backquote"] as const;

/** What the keys of SIGNS write, for each layout of xkeyboard-config that a Windows PC has often. "" is a key that says nothing sure. */
const LAYOUTS: [layout: string, variant: string, label: string, signs: string[]][] = [
	["us", "", "English (US)", ["q", "w", "y", "z", "m", ";", "'", "[", "-", "2", "/", "", "`"]],
	["gb", "", "English (UK)", ["q", "w", "y", "z", "m", ";", "'", "[", "-", "2", "/", "\\", "`"]],
	["de", "", "German", ["q", "w", "z", "y", "m", "ö", "ä", "ü", "ß", "2", "-", "<", "^"]],
	["ch", "", "German (Switzerland)", ["q", "w", "z", "y", "m", "ö", "ä", "ü", "'", "2", "-", "<", "§"]],
	["ch", "fr", "French (Switzerland)", ["q", "w", "z", "y", "m", "é", "à", "è", "'", "2", "-", "<", "§"]],
	["fr", "", "French", ["a", "z", "y", "w", ",", "m", "ù", "^", ")", "é", "!", "<", "²"]],
	["be", "", "Belgian", ["a", "z", "y", "w", ",", "m", "ù", "^", ")", "é", "=", "<", "²"]],
	["es", "", "Spanish", ["q", "w", "y", "z", "m", "ñ", "´", "`", "'", "2", "-", "<", "º"]],
	["latam", "", "Spanish (Latin America)", ["q", "w", "y", "z", "m", "ñ", "{", "´", "'", "2", "-", "<", "|"]],
	["it", "", "Italian", ["q", "w", "y", "z", "m", "ò", "à", "è", "'", "2", "-", "<", "\\"]],
	["pt", "", "Portuguese", ["q", "w", "y", "z", "m", "ç", "º", "+", "'", "2", "-", "<", "\\"]],
	["br", "", "Portuguese (Brazil)", ["q", "w", "y", "z", "m", "ç", "~", "´", "-", "2", ";", "\\", "'"]],
	["pl", "", "Polish", ["q", "w", "y", "z", "m", ";", "'", "[", "-", "2", "/", "\\", "`"]],
	["cz", "", "Czech", ["q", "w", "z", "y", "m", "ů", "§", "ú", "=", "ě", "-", "\\", ";"]],
	["hu", "", "Hungarian", ["q", "w", "z", "y", "m", "é", "á", "ő", "ü", "2", "-", "í", "0"]],
	["se", "", "Swedish", ["q", "w", "y", "z", "m", "ö", "ä", "å", "+", "2", "-", "<", "§"]],
	["no", "", "Norwegian", ["q", "w", "y", "z", "m", "ø", "æ", "å", "+", "2", "-", "<", "|"]],
	["dk", "", "Danish", ["q", "w", "y", "z", "m", "æ", "ø", "å", "+", "2", "-", "<", "½"]],
	["tr", "", "Turkish", ["q", "w", "y", "z", "m", "ş", "i", "ğ", "*", "2", ".", "<", "\""]],
	["ru", "", "Russian", ["й", "ц", "н", "я", "ь", "ж", "э", "х", "-", "2", ".", "\\", "ё"]],
	["ua", "", "Ukrainian", ["й", "ц", "н", "я", "ь", "ж", "є", "х", "-", "2", ".", "/", "'"]],
];

export interface Layout {
	layout: string;
	variant: string;
	label: string;
}

export const layouts: readonly Layout[] = LAYOUTS.map(([layout, variant, label]) => ({ layout, variant, label }));

/** The layout whose keys agree best with the map of the browser. */
export function matchLayout(map: { get(code: string): string | undefined }): Layout | null {
	let best: Layout | null = null, most = 0;
	for (const [layout, variant, label, signs] of LAYOUTS) {
		let n = 0;
		SIGNS.forEach((code, i) => {
			const has = map.get(code);
			if (has !== undefined && signs[i]) n += has === signs[i] ? 1 : -1;
		});
		if (n > most) [best, most] = [{ layout, variant, label }, n];
	}
	return best;
}

/** The user's layout. Chromium tells it; a browser that does not gets the usual one of its language. */
export async function guessLayout(): Promise<Layout> {
	const kb = (navigator as { keyboard?: { getLayoutMap?(): Promise<Map<string, string>> } }).keyboard;
	const map = await kb?.getLayoutMap?.().catch(() => null);
	const found = map && map.size ? matchLayout(map) : null;
	if (found) return found;
	const [lang, region] = (navigator.language || "en-US").toLowerCase().split("-");
	if (region === "ch" && lang === "fr") return layouts.find((l) => l.layout === "ch" && l.variant === "fr")!;
	const id = lang === "en" ? (region === "gb" ? "gb" : "us") : lang === "de" && region === "ch" ? "ch" : ({ sv: "se", nb: "no", da: "dk", cs: "cz", uk: "ua" } as Record<string, string>)[lang!] ?? lang!;
	return layouts.find((l) => l.layout === id) ?? layouts[0]!;
}
