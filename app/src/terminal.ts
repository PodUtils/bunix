// SPDX-License-Identifier: 0BSD
// The terminal of the page: xterm.js (MIT) on the console of the machine.
//
// Copy and paste work as in other Windows programs: Ctrl+C copies when text
// is selected and stops the program when not; Ctrl+V pastes. The paste is
// the browser's own, so it needs no permission.

import { FitAddon } from "@xterm/addon-fit";
import { SerializeAddon } from "@xterm/addon-serialize";
import { Terminal } from "@xterm/xterm";

const DARK = { background: "#14161a", foreground: "#e6e6e6", cursor: "#7dd3a0", cursorAccent: "#14161a", selectionBackground: "#3b5a7a" };
const LIGHT = {
	background: "#fbfbfa", foreground: "#1d2126", cursor: "#1f7a4d", cursorAccent: "#fbfbfa", selectionBackground: "#b9d5f0",
	yellow: "#8a6100", brightYellow: "#7a5600", white: "#5b616a", brightWhite: "#30353c", green: "#1f7a4d", brightGreen: "#17663f", cyan: "#0b7285", brightCyan: "#096071",
	blue: "#1f5fbf", brightBlue: "#1c56ad", magenta: "#8a3a9b", brightMagenta: "#7a3289", red: "#b02a2a", brightRed: "#a32424", black: "#1d2126", brightBlack: "#5b616a",
};

export class Screen {
	readonly term: Terminal;
	#fit = new FitAddon();
	#text = new SerializeAddon();
	onInput: (data: string) => void = () => {};
	onSize: (cols: number, rows: number) => void = () => {};

	constructor(box: HTMLElement) {
		const light = matchMedia("(prefers-color-scheme: light)");
		const t = this.term = new Terminal({
			fontFamily: '"Cascadia Mono", Consolas, "DejaVu Sans Mono", Menlo, monospace', fontSize: 15, cursorBlink: true, scrollback: 5000,
			theme: light.matches ? LIGHT : DARK, allowProposedApi: true, screenReaderMode: false,
		});
		light.addEventListener("change", () => (t.options.theme = light.matches ? LIGHT : DARK));
		t.loadAddon(this.#fit);
		t.loadAddon(this.#text);
		t.open(box);
		t.onData((d) => this.onInput(d));
		t.onResize(({ cols, rows }) => this.onSize(cols, rows));
		t.attachCustomKeyEventHandler((e) => this.#key(e));
		new ResizeObserver(() => this.fit()).observe(box);
		this.fit();
	}

	#key(e: KeyboardEvent): boolean {
		if (e.type !== "keydown" || !e.ctrlKey || e.altKey || e.metaKey) return true;
		const k = e.key.toLowerCase();
		if (k === "c" && (e.shiftKey || this.term.hasSelection())) {
			e.preventDefault();
			void this.copy();
			return false;
		}
		// The browser sends the event "paste", and xterm.js takes the text from it.
		if (k === "v") return false;
		return true;
	}

	async copy(): Promise<void> {
		const text = this.term.getSelection();
		if (!text) return;
		await navigator.clipboard.writeText(text).catch(() => {
			// No permission: the old way needs none.
			document.execCommand("copy");
		});
		this.term.clearSelection();
	}

	fit(): void {
		const { clientWidth, clientHeight } = this.term.element?.parentElement ?? { clientWidth: 0, clientHeight: 0 };
		// A hidden box has no size, and the guest must not get 1 column.
		if (clientWidth > 50 && clientHeight > 30) this.#fit.fit();
	}

	get size(): { cols: number; rows: number } {
		return { cols: this.term.cols, rows: this.term.rows };
	}

	write(data: Uint8Array | string): void {
		this.term.write(data);
	}

	focus(): void {
		this.term.focus();
	}

	clear(): void {
		this.term.reset();
	}

	/** The screen and the last lines above it, to show them again in a new page. */
	save(): string {
		return this.#text.serialize({ scrollback: 300 });
	}
}
