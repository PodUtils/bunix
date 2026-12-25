// SPDX-License-Identifier: 0BSD
// What the user types before the shell goes on. The page shows it, and gives
// it to the shell in its order. Without this a person who types right after
// a reload loses whole commands.

import type { EarlyKeys, Taken } from "./keys-early.ts";
import type { View } from "./ui.ts";
import { words } from "./words.ts";

/** Time for an unfamiliar prompt after the guest boot check ends (ms). */
const LONGEST = 15_000;
/** The prompt of a shell, at the end of all output so far. */
const PROMPT = /[$#%>] $/;
/** A line that asks for a secret: what comes next is not shown. */
const SECRET = /(password|passphrase|pin)\b[^\n]*: ?$/i;

/**
 * What the terminal says by itself: where its cursor is, its colours, the
 * focus, the mouse. A program in Linux waits for it now, and later it would
 * stand in the line of the shell as text.
 */
const REPLY = /^\x1b(?:\[[?>]?[\d;]*(?:[RcntIO]|\$y)|\[[<M].|[P\]].)/;

/** The text of the keys as a person reads them. */
export function readable(list: readonly Taken[]): string {
	let out: string[] = [];
	for (const t of list) for (const c of "paste" in t ? t.paste.replace(/\r?\n/g, "\r") : t.keys.startsWith("\x1b") ? "" : t.keys) {
		if (c === "\x7f") out.pop();
		else if (c === "\r") out.push(" ⏎ ");
		else if (c === "\x03" || c === "\x15") out = [];
		else if (c >= " ") out.push(c);
	}
	return out.slice(-80).join("");
}

export interface TypedOptions {
	early: EarlyKeys;
	/** Give them to the shell. */
	keys: (data: string) => void;
	/** What the terminal sends for a pasted text. */
	pasted: (text: string) => string;
	/** Wait until the terminal has applied the paste mode set by the guest. */
	afterOutput: (done: () => void) => void;
	/** The terminal gets the focus, because the user types into it. */
	focus: () => void;
	/** The line on the page. "": there is none. */
	show: (text: string) => void;
	/** The last line on the screen at the end of the last visit asked for a secret. */
	secret: () => boolean;
	later?: (fn: () => void, ms: number) => void;
}

export class Typed {
	#o: TypedOptions;
	#open = false;
	/** Counts the starts: a promise of an earlier one opens nothing. */
	#start = 0;
	#tail = "";

	constructor(o: TypedOptions) {
		this.#o = o;
		o.early.holding = () => !this.#open;
		o.early.onTake = () => this.#look();
		this.#look();
	}

	/** Somebody typed or pasted something that Linux does not have yet. */
	get waits(): boolean {
		return this.#o.early.list.length > 0;
	}

	/** Linux starts, or starts again: from now on the keys wait. */
	hold(): void {
		this.#open = false;
		this.#start++;
		this.#tail = "";
	}

	/** A prompt can have any form. Keep the console usable even if the guest boot check failed. */
	bootChecked(): void {
		if (this.#open) return;
		const mine = this.#start;
		(this.#o.later ?? ((fn, ms) => void setTimeout(fn, ms)))(() => { if (mine === this.#start) this.open(); }, LONGEST);
	}

	/** Output of the machine: the prompt can be there. */
	output(data: Uint8Array): void {
		if (this.#open) return;
		// The colours and the cursor say nothing about it.
		this.#tail = (this.#tail + new TextDecoder().decode(data)).slice(-400);
		if (PROMPT.test(this.#tail.replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g, ""))) this.open();
	}

	/** The shell takes keys now. */
	open(): void {
		const mine = this.#start;
		const send = () => {
			if (mine !== this.#start || this.#open) return;
			this.#open = true;
			this.#look();
		};
		if (this.#o.early.list.some(t => "paste" in t)) this.#o.afterOutput(send);
		else send();
	}

	/** Keys from the terminal itself. */
	input(data: string): void {
		if (REPLY.test(data) || this.#open && !this.#o.early.list.length) return this.#o.keys(data);
		this.#o.early.list.push({ keys: data });
		this.#look();
	}

	/** A page without a Linux: what came is for nobody. */
	view(v: View): void {
		if (["wait", "steps", "machine"].includes(v)) return this.#look();
		this.#o.early.list.length = 0;
		this.#o.show("");
	}

	#look(): void {
		const { list } = this.#o.early;
		if (!this.#open) {
			const text = readable(list);
			return this.#o.show(text && words.typed(this.#o.secret() ? "•".repeat(text.length) : text));
		}
		this.#o.show("");
		if (list.length) this.#o.focus();
		for (let t; (t = list.shift());) this.#o.keys("paste" in t ? this.#o.pasted(t.paste) : t.keys);
	}
}

export const asksForSecret = (screen: string): boolean => SECRET.test(screen.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ""));
