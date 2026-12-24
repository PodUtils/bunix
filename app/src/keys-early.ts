// SPDX-License-Identifier: 0BSD
// The first script of the page. A person types as soon as the page is there,
// and long before Linux goes on or the terminal has the focus. So the keys
// and the pasted text that would go to nobody are kept here, in their order,
// until typed.ts gives them to the shell. It is a script of its own, because
// the page itself is large and comes later.

import { bytesOf } from "./key-bytes.ts";

export type Taken = { keys: string } | { paste: string };
export interface EarlyKeys {
	list: Taken[];
	/** Something came. */
	onTake: (() => void) | null;
}

const early: EarlyKeys = { list: [], onTake: null };
(globalThis as { bunixKeys?: EarlyKeys }).bunixKeys = early;

/** Nothing on the page has the focus, and the page shows or starts a Linux. */
function nobody(): boolean {
	const a = document.activeElement, view = document.body?.dataset.view;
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
	return e.key === "Tab" && !early.list.length && document.body?.dataset.view !== "machine";
}

addEventListener("keydown", (e) => {
	const keys = e.isComposing || !nobody() || browsers(e) ? null : bytesOf(e);
	if (keys !== null) take(e, { keys });
}, true);
addEventListener("paste", (e) => {
	const paste = nobody() ? e.clipboardData?.getData("text/plain") : "";
	if (paste) take(e, { paste });
}, true);
