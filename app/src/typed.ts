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
	bracketed: () => boolean;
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
	#pasteReady = false;
	/** Counts the starts: a promise of an earlier one opens nothing. */
	#start = 0;
	#tail = "";

	constructor(o: TypedOptions) {
		this.#o = o;
		o.early.holding = () => !this.#pasteReady;
		o.early.onTake = () => this.#look();
		this.#look();
	}

	/** Linux starts, or starts again: from now on the keys wait. */
	hold(): void {
		this.#open = false;
		this.#pasteReady = false;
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
	open(resumed = false): void {
		const mine = this.#start;
		// A paste can arrive after focus, while xterm still has saved output to parse.
		this.#o.afterOutput(() => {
			if (mine !== this.#start) return;
			this.#open = true;
			this.#pasteReady ||= resumed || this.#o.bracketed();
			this.#look();
		});
	}

	/** A slow login can set paste mode after a status line looked like a prompt. */
	parsed(): void {
		if (this.#open && !this.#pasteReady && this.#o.bracketed()) {
			this.#pasteReady = true;
			if (this.#o.early.list.length) this.#look();
		}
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
		if (this.#open && list.length) {
			this.#o.focus();
			while (list.length) {
				const item = list[0]!;
				if (!this.#pasteReady && "paste" in item && /[\r\n]/.test(item.paste)) {
					const at = list.findIndex(t => "keys" in t && (t.keys === "\r" || t.keys === "\x03"));
					if (at < 0) break;
					const key = list[at]!;
					if ("keys" in key && key.keys === "\x03") {
						list.splice(0, at);
						continue;
					}
				}
				list.shift();
				this.#o.keys("paste" in item ? this.#o.pasted(item.paste) : item.keys);
			}
		}
		if (!list.length) return this.#o.show("");
		const text = readable(list);
		const preview = this.#o.secret() ? "•".repeat(text.length) : text;
		this.#o.show(text && (this.#open ? words.heldPaste(preview) : words.typed(preview)));
	}
}

export const asksForSecret = (screen: string): boolean => SECRET.test(screen.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ""));
