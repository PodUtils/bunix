// SPDX-License-Identifier: 0BSD
// What the user does with keyboard and mouse, on its way to the guest, in its
// order. It waits in two cases: a paste needs its text in the guest first,
// and a machine that gets a new worker takes nothing for a second or two.

import type { ToGuest } from "./protocol.ts";

/** No paste event after the keys: the clipboard is empty, or the browser does not send one here. */
const EVENT_MS = 400;
/** The answer for a paste event does not come: more than all waits behind it together. */
const ANSWER_MS = 8000;
/** More than this waits for nobody. */
const MOST = 1000;
/** Shift, Ctrl, Alt and AltGr, Super, on both sides. */
const MODIFIERS = new Set([42, 54, 29, 97, 56, 100, 125, 126]);

/** The press of a key that waits for its text. */
interface Paste {
	t: "paste";
	code: number;
	/** Whether the guest gets the press; null: not known yet. */
	go: boolean | null;
	/** Its paste event came. */
	event: boolean;
	timer: ReturnType<typeof setTimeout>;
}

export class InputLine {
	#post: (m: ToGuest) => void;
	#lost: () => void;
	#line: (ToGuest | Paste)[] = [];
	#paused = false;
	/** Modifiers that the guest has down: those that were posted, not those that wait. */
	#down = new Set<number>();

	/** `lost`: too much waited, and it is gone. */
	constructor(post: (m: ToGuest) => void, lost: () => void = () => {}) {
		this.#post = post;
		this.#lost = lost;
	}

	#out(m: ToGuest): void {
		if (m.t === "key" && MODIFIERS.has(m.code)) this.#down[m.down ? "add" : "delete"](m.code);
		if (m.t === "release") this.#down.clear();
		this.#post(m);
	}

	send(m: ToGuest): void {
		if (!this.#paused && !this.#line.length) return this.#out(m);
		// Of a way of the pointer only the end counts.
		if (m.t === "move" && this.#line.at(-1)?.t === "move") this.#line.pop();
		if (this.#line.length >= MOST) {
			this.#drop();
			this.#line = [{ t: "release" }];
			this.#lost();
		}
		this.#line.push(m);
		this.#go();
	}

	/** Take the press of the key `code`, which pastes: it waits for its text. `none` answers when no paste event comes. */
	paste(code: number, none: () => boolean): void {
		const p: Paste = { t: "paste", code, go: null, event: false, timer: setTimeout(() => {
			p.event = true;
			this.#answer(p, none());
		}, EVENT_MS) };
		this.#line.push(p);
	}

	/** The paste event of the oldest paste that has none yet. Call the answer when the guest has the text (true), or will not get it. Without such a paste: null. */
	pasteEvent(): ((go: boolean) => void) | null {
		const p = this.#line.find((x): x is Paste => x.t === "paste" && !x.event);
		if (!p) return null;
		p.event = true;
		clearTimeout(p.timer);
		p.timer = setTimeout(() => this.#answer(p, false), ANSWER_MS);
		return (go) => this.#answer(p, go);
	}

	#answer(p: Paste, go: boolean): void {
		clearTimeout(p.timer);
		p.go ??= go;
		this.#go();
	}

	#go(): void {
		while (!this.#paused && this.#line.length) {
			const m = this.#line[0]!;
			if (m.t === "paste" && m.go === null) return;
			this.#line.shift();
			// Without its press, the release of the key says nothing to the guest.
			if (m.t !== "paste") this.#out(m);
			else if (m.go) this.#out({ t: "key", code: m.code, down: true });
		}
	}

	/** The guest takes nothing until resume(). */
	pause(): void {
		if (this.#paused) return;
		this.#paused = true;
		// The guest lets go of all keys when it comes back. What it had down goes down again first.
		this.#line.unshift(...[...this.#down].map((code): ToGuest => ({ t: "key", code, down: true })));
		this.#down.clear();
	}

	resume(): void {
		if (!this.#paused) return;
		this.#paused = false;
		this.#go();
	}

	#drop(): void {
		for (const m of this.#line) if (m.t === "paste") clearTimeout(m.timer);
	}

	/** A new connection. A paste without its text is over; all else that waits for the new worker stays. */
	clear(): void {
		this.#drop();
		this.#line = this.#paused ? this.#line.flatMap((m) => (m.t !== "paste" ? [m] : m.go ? [{ t: "key", code: m.code, down: true }] : [])) : [];
		if (!this.#paused) this.#down.clear();
	}
}
