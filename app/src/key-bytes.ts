// SPDX-License-Identifier: 0BSD
// What a terminal sends for a key. Only for the keys that nobody else took
// (keys-early.ts): in the terminal itself xterm.js does it.

const NAMED: Record<string, string> = {
	Enter: "\r", Backspace: "\x7f", Tab: "\t", Escape: "\x1b", Delete: "\x1b[3~", Home: "\x1b[H", End: "\x1b[F",
	ArrowUp: "\x1b[A", ArrowDown: "\x1b[B", ArrowRight: "\x1b[C", ArrowLeft: "\x1b[D",
};
/** With Ctrl. The others mean something for the browser: A marks all, R loads the page again, T and W are tabs, V sends the event "paste". */
const CONTROL = "cdekluz";

/** Null: this key is not for the shell. */
export function bytesOf(e: Pick<KeyboardEvent, "key" | "ctrlKey" | "altKey" | "metaKey" | "shiftKey" | "getModifierState">): string | null {
	const { key } = e, one = [...key].length === 1;
	if (e.metaKey) return null;
	// AltGr is Ctrl and Alt on Windows, and gives a character: @ or \ on many keyboards.
	if (one && (e.getModifierState("AltGraph") || !e.ctrlKey && !e.altKey)) return key;
	if (one && e.ctrlKey && !e.altKey && !e.shiftKey) return CONTROL.includes(key.toLowerCase()) ? String.fromCharCode(key.toLowerCase().charCodeAt(0) & 31) : null;
	return e.ctrlKey || e.altKey ? null : NAMED[key] ?? null;
}
