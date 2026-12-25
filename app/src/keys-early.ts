// SPDX-License-Identifier: 0BSD
// The first script of the page. A person types as soon as the page is there,
// and long before Linux goes on or the terminal has the focus. So the keys
// and the pasted text that would go to nobody are kept here, in their order,
// until typed.ts gives them to the shell. It is a script of its own, because
// the page itself is large and comes later. It also sees when that does not
// come (loads.ts).

import { bytesOf } from "./key-bytes.ts";
import { loads } from "./loads.ts";

export type Taken = { keys: string } | { paste: string };
export interface EarlyKeys {
	list: Taken[];
	/** Something came. */
	onTake: (() => void) | null;
	/** A focused terminal also queues paste until login. */
	holding?: () => boolean;
}

const early: EarlyKeys = { list: [], onTake: null };
(globalThis as { bunixKeys?: EarlyKeys }).bunixKeys = early;

const parts = loads({
	store: { getItem: (k) => sessionStorage.getItem(k), setItem: (k, v) => sessionStorage.setItem(k, v), removeItem: (k) => sessionStorage.removeItem(k) },
	key: `bunix.loads:${location.pathname}`, reload: () => location.reload(), after: (ms, fn) => void setTimeout(fn, ms),
});
// The event of an element does not rise, but it passes here on its way down.
addEventListener("error", (e) => e.target instanceof HTMLElement && parts.failed(e.target as HTMLElement & { type?: string; rel?: string }), true);
addEventListener("load", () => parts.loaded());

/** "Open Linux" was pressed, and the picture grows into the window. The button has the focus still, but the user is in Linux. */
const opens = (): boolean => document.body?.dataset.cover === "in";

/** Nothing on the page has the focus, and the page shows or starts a Linux. */
function nobody(): boolean {
	const a = document.activeElement, view = document.body?.dataset.view;
	if (opens()) return !document.querySelector("dialog[open]");
	// A button that is gone from the page keeps the focus for a moment.
	return (!a || a === document.body || a === document.documentElement || !a.checkVisibility()) && !document.querySelector("dialog[open]") && (!view || ["wait", "steps", "machine"].includes(view));
}

function take(e: Event, t: Taken): void {
	e.preventDefault();
	e.stopImmediatePropagation();
	early.list.push(t);
	early.onTake?.();
}

/** The browser has its own use for this key now. */
function browsers(e: KeyboardEvent): boolean {
	// The user marked text on the page, and copies it. For Linux it would be the end of the program that runs.
	if (e.ctrlKey && e.key.toLowerCase() === "c") return !!getSelection()?.toString();
	// Without a mouse, Tab is the way to the buttons. In a line that was begun it completes a name.
	return e.key === "Tab" && !early.list.length && document.body?.dataset.view !== "machine" && !opens();
}

addEventListener("keydown", (e) => {
	// The key that pressed the button is down still. It is not a line for the shell.
	if (opens() && e.repeat && (e.key === "Enter" || e.key === " ")) return e.preventDefault();
	const keys = e.isComposing || !nobody() || browsers(e) ? null : bytesOf(e);
	if (keys !== null) take(e, { keys });
}, true);
addEventListener("paste", (e) => {
	const terminal = early.holding?.() && e.target instanceof Node && document.getElementById("term")?.contains(e.target);
	const paste = nobody() || terminal ? e.clipboardData?.getData("text/plain") : "";
	if (paste) take(e, { paste });
}, true);
