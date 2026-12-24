// SPDX-License-Identifier: 0BSD
// The terminal of the page: xterm.js (MIT) on the console of the machine.
//
// Copy and paste work as in other Windows programs: Ctrl+C copies when text
// is selected and stops the program when not; Ctrl+V pastes. The paste is
// the browser's own, so it needs no permission.

import { FitAddon } from "@xterm/addon-fit";
import { SerializeAddon } from "@xterm/addon-serialize";
import { Terminal, type ITheme } from "@xterm/xterm";
import { isDark, onTheme } from "../../design/src/theme.ts";
import tokens from "../../design/tokens.json" with { type: "json" };

const NAMES = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white", "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite"] as const;
/** The colours of the look, light or dark. */
function theme(): ITheme {
	const { colors, selection, cursor, background, foreground } = tokens.terminal[isDark() ? "dark" : "light"];
	return { background, foreground, cursor, cursorAccent: background, selectionBackground: selection, ...Object.fromEntries(NAMES.map((n, i) => [n, colors[i]!])) };
}

export class Screen {
	readonly term: Terminal;
	#fit = new FitAddon();
	#text = new SerializeAddon();
	onInput: (data: string) => void = () => {};
	onSize: (cols: number, rows: number) => void = () => {};

	constructor(box: HTMLElement) {
		const t = this.term = new Terminal({
			fontFamily: '"Cascadia Mono", Consolas, "DejaVu Sans Mono", Menlo, monospace', fontSize: 15, cursorBlink: true, scrollback: 5000,
			theme: theme(), minimumContrastRatio: 4.5, allowProposedApi: true, screenReaderMode: false,
		});
		onTheme(() => (t.options.theme = theme()));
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
		// A double click on an empty place selects nothing that can be copied: then it is the key that stops a program.
		if (k === "c" && (e.shiftKey || this.term.getSelection())) {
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

	/** What the terminal sends for a pasted text: a shell that can tell it from keys does not run it at once. */
	pasted(text: string): string {
		const lines = text.replace(/\r?\n/g, "\r");
		return this.term.modes.bracketedPasteMode ? `\x1b[200~${lines}\x1b[201~` : lines;
	}

	/** The line with the cursor. */
	get line(): string {
		const b = this.term.buffer.active;
		return b.getLine(b.baseY + b.cursorY)?.translateToString(true) ?? "";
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
