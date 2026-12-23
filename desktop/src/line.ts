// SPDX-License-Identifier: 0BSD
// The keys and buttons of the user on their way to the guest, in their order.
// They wait in two cases: a paste needs its text in the guest first, and a
// machine that gets a new worker takes nothing for a second or two.

import type { ToGuest } from "./protocol.ts";

/** No paste event after the keys: the clipboard is empty, or the browser does not send one here. */
const EVENT_MS = 400;
/** More than this waits for nobody. */
const MOST = 1000;
/** Shift, Ctrl, Alt and AltGr, Super, on both sides. */
const MODIFIERS = new Set([42, 54, 29, 97, 56, 100, 125, 126]);

interface Paste {
	t: "paste";
	/** The key that waits for the text. */
	code: number;
	/** null: not known yet. */
	go: boolean | null;
	/** Its paste event came. */
	event: boolean;
	timer: ReturnType<typeof setTimeout>;
}

export class InputLine {
	#post: (m: ToGuest) => void;
	#line: (ToGuest | Paste)[] = [];
	#paused = false;
	/** Modifiers that the user holds. */
	#held = new Set<number>();

	constructor(post: (m: ToGuest) => void) {
		this.#post = post;
	}

	send(m: ToGuest): void {
		if (m.t === "key" && MODIFIERS.has(m.code)) this.#held[m.down ? "add" : "delete"](m.code);
		if (m.t === "release") this.#held.clear();
		if (!this.#paused && !this.#line.length) return this.#post(m);
		if (this.#line.length < MOST) this.#line.push(m);
	}

	/** The keys for a paste: the key `code` that comes next waits for its text. `none` answers when no paste event comes. */
	paste(code: number, none: () => boolean): void {
		const p: Paste = { t: "paste", code, go: null, event: false, timer: setTimeout(() => {
			p.event = true;
			p.go = none();
			this.#go();
		}, EVENT_MS) };
		this.#line.push(p);
	}

	/** The paste event of the oldest paste that has none yet. Call the answer when the guest has the text (true), or will not get it. */
	pasteEvent(): (go: boolean) => void {
		const p = this.#line.find((x): x is Paste => x.t === "paste" && !x.event);
		if (!p) return () => {};
		p.event = true;
		clearTimeout(p.timer);
		return (go) => {
			p.go = go;
			this.#go();
		};
	}

	#go(): void {
		while (!this.#paused && this.#line.length) {
			const m = this.#line[0]!;
			if (m.t === "paste" && m.go === null) return;
			this.#line.shift();
			if (m.t !== "paste") this.#post(m);
			else if (!m.go) {
				// Not this key. Its release has no meaning then.
				const at = this.#line.findIndex((x) => x.t === "key" && x.down && x.code === m.code);
				if (at >= 0) this.#line.splice(at, 1);
			}
		}
	}

	/** The guest takes nothing until resume(). */
	pause(): void {
		if (this.#paused) return;
		this.#paused = true;
		// The guest lets go of all keys when it comes back. What the user still holds goes down again first.
		this.#line.unshift(...[...this.#held].map((code): ToGuest => ({ t: "key", code, down: true })));
	}

	resume(): void {
		if (!this.#paused) return;
		this.#paused = false;
		this.#go();
	}

	/** A new connection. A paste that waits for the old one is over; the keys that wait for the new one stay. */
	clear(): void {
		for (const m of this.#line) if (m.t === "paste") clearTimeout(m.timer);
		this.#line = this.#paused ? this.#line.filter((m) => m.t !== "paste") : [];
	}
}
