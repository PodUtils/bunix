// SPDX-License-Identifier: 0BSD
// The keys that enter and leave the full screen (immersive.ts).

/** The shortcuts to choose from, all with Ctrl+Alt: the first one is the default. */
export const SHORTCUTS: Record<string, string[]> = { "Ctrl+Alt+Enter": ["Enter", "NumpadEnter"], "Ctrl+Alt+Home": ["Home"], "Ctrl+Alt+Space": ["Space"] };

type Keys = Pick<KeyboardEvent, "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">;
/** AltGr is Ctrl+Alt for the browser too, but it writes signs: it is no shortcut. */
export const isShortcut = (e: Keys & { isComposing?: boolean; key?: string; keyCode?: number; getModifierState?(k: string): boolean }, name: string): boolean => {
	// Windows can mark the first IME key before compositionstart.
	if (e.isComposing || e.key === "Process" || e.key === "Dead" || e.keyCode === 229) return false;
	return e.ctrlKey && e.altKey && !e.shiftKey && !e.metaKey && !e.getModifierState?.("AltGraph") && Object.hasOwn(SHORTCUTS, name) && SHORTCUTS[name]!.includes(e.code);
};

/** Serial terminals receive bytes. A desktop receives physical keys. */
export interface GuestShortcut {
	codes: string[];
	terminal?: string;
}
export const GUEST_SHORTCUTS: ReadonlyMap<string, GuestShortcut> = new Map<string, GuestShortcut>([
	["Esc", { codes: ["Escape"], terminal: "\x1b" }],
	["Print Screen", { codes: ["PrintScreen"] }],
	["Alt+Space", { codes: ["AltLeft", "Space"], terminal: "\x1b " }],
	["Alt+Tab", { codes: ["AltLeft", "Tab"], terminal: "\t" }],
	["Ctrl+W", { codes: ["ControlLeft", "KeyW"], terminal: "\x17" }],
	["Ctrl+T", { codes: ["ControlLeft", "KeyT"], terminal: "\x14" }],
	["Ctrl+N", { codes: ["ControlLeft", "KeyN"], terminal: "\x0e" }],
	["Alt+F4", { codes: ["AltLeft", "F4"], terminal: "\x1b[1;3S" }],
	["Windows key", { codes: ["MetaLeft"] }],
	["Win+Space", { codes: ["MetaLeft", "Space"] }],
	["Win+D", { codes: ["MetaLeft", "KeyD"] }],
	["Win+L", { codes: ["MetaLeft", "KeyL"] }],
	["Ctrl+Esc", { codes: ["ControlLeft", "Escape"], terminal: "\x1b" }],
	["Ctrl+Shift+Esc", { codes: ["ControlLeft", "ShiftLeft", "Escape"], terminal: "\x1b" }],
	["Ctrl+Alt+Del", { codes: ["ControlLeft", "AltLeft", "Delete"], terminal: "\x1b[3;7~" }],
]);

/** Use the same focused desktop input element as the physical keyboard. */
export function sendDesktopShortcut(target: Element, codes: readonly string[]): void {
	const down = new Set<string>();
	const event = (code: string, press: boolean) => {
		if (press) down.add(code);
		else down.delete(code);
		const key = code === "Space" ? " " : code.startsWith("Key") ? code.slice(3).toLowerCase() : code.replace(/Left$/, "");
		target.dispatchEvent(new KeyboardEvent(press ? "keydown" : "keyup", {
			code, key, cancelable: true, ctrlKey: down.has("ControlLeft"), metaKey: down.has("MetaLeft"),
			altKey: down.has("AltLeft"), shiftKey: down.has("ShiftLeft"),
		}));
	};
	for (const code of codes) event(code, true);
	for (const code of codes.toReversed()) event(code, false);
}
