// SPDX-License-Identifier: 0BSD
// What the user does with keyboard and mouse, on its way to the guest, in its
// order. It waits in three cases:
// - a paste needs its text in the guest first;
// - a machine that gets a new worker takes nothing for a second or two;
// - Linux has a queue for the mouse and another one for the keyboard. A busy X
//   server reads one before the other, and then a letter lands where the user
//   was before the click. And a queue has room for some 15 keys only. So the
//   line asks for a sign that X has taken what was sent (`sync`).

import type { ToGuest } from "./protocol.ts";

/** No paste event after the keys: the clipboard is empty, or the browser does not send one here. */
const EVENT_MS = 400;
/** The answer for a paste event does not come: more than all waits behind it together. */
const ANSWER_MS = 8000;
/** More than this waits for nobody. */
const MOST = 1000;
/** So many keys and buttons go out before the line asks for a sign, and so many at most without one. */
const ASK = 8, FULL = 16;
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
	install?: () => Promise<boolean>;
	timer: ReturnType<typeof setTimeout>;
}

export class InputLine {
	#post: (m: ToGuest) => void;
	#lost: () => void;
	#line: (ToGuest | Paste)[] = [];
	#paused = false;
	#sync: () => Promise<void> | null;
	/** Keys, or buttons, that X did not take yet as far as we know: never both. */
	#open = 0;
	#kind: ToGuest["t"] = "key";
	#asking = false;
	/** Counts the connections, for a sign that comes late. */
	#link = 0;
	/** Modifiers that the guest has down: those that were posted, not those that wait. */
	#down = new Set<number>();

	/** `lost`: too much waited, and it is gone. `sync` resolves when X has taken all that was posted; null: nobody can say it. */
	constructor(post: (m: ToGuest) => void, lost: () => void = () => {}, sync: () => Promise<void> | null = () => null) {
		this.#post = post;
		this.#lost = lost;
		this.#sync = sync;
	}

	#ask(): void {
		if (this.#asking) return;
		const n = this.#open, link = this.#link, p = this.#sync();
		if (!p) return void (this.#open = 0);
		this.#asking = true;
		void p.then(() => {
			if (link !== this.#link) return;
			this.#asking = false;
			this.#open -= n;
			this.#go();
		});
	}

	/** This one must wait for X. */
	#early(m: ToGuest | Paste): boolean {
		const kind = m.t === "paste" ? "key" : m.t;
		// Leave room for the release. A short tap must not repeat while its release waits for an answer.
		const limit = m.t === "paste" || ((m.t === "key" || m.t === "button") && m.down) ? FULL - 1 : FULL;
		if (!this.#open || (kind !== "key" && kind !== "button") || (kind === this.#kind && this.#open < limit)) return false;
		this.#ask();
		return this.#open > 0;
	}

	#out(m: ToGuest): void {
		if (m.t === "key" && MODIFIERS.has(m.code)) this.#down[m.down ? "add" : "delete"](m.code);
		if (m.t === "release") this.#down.clear();
		this.#post(m);
		if (m.t === "key" || m.t === "button") {
			this.#open++;
			this.#kind = m.t;
			// Ask early, so that the sign is there before the user does the next thing.
			if (this.#open >= ASK || (m.t === "button" && !m.down)) this.#ask();
		} else if (m.t === "move" && this.#open && this.#kind === "key") this.#ask();
	}

	send(m: ToGuest): void {
		if (!this.#paused && !this.#line.length && !this.#early(m)) return this.#out(m);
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

	/** Attach the browser event to its shortcut. Install new text when the earlier keys have reached the guest. */
	pasteEvent(): ((answer: boolean | (() => Promise<boolean>)) => void) | null {
		const p = this.#line.find((x): x is Paste => x.t === "paste" && !x.event);
		if (!p) return null;
		p.event = true;
		clearTimeout(p.timer);
		p.timer = setTimeout(() => this.#answer(p, false), ANSWER_MS);
		return (answer) => {
			if (typeof answer === "boolean") return this.#answer(p, answer);
			clearTimeout(p.timer);
			p.install = answer;
			this.#go();
		};
	}

	#answer(p: Paste, go: boolean): void {
		clearTimeout(p.timer);
		p.go ??= go;
		this.#go();
	}

	#go(): void {
		while (!this.#paused && this.#line.length) {
			const m = this.#line[0]!;
			if (m.t === "paste" && m.go === null) {
				if (!m.install) return;
				if (this.#open) this.#ask();
				if (this.#open) return;
				const install = m.install;
				delete m.install;
				m.timer = setTimeout(() => this.#answer(m, false), ANSWER_MS);
				void install().then((go) => this.#answer(m, go), () => this.#answer(m, false));
				return;
			}
			if (this.#early(m)) return;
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
		this.#link++;
		this.#open = 0;
		this.#asking = false;
		this.#line = this.#paused ? this.#line.flatMap((m) => (m.t !== "paste" ? [m] : m.go ? [{ t: "key", code: m.code, down: true }] : [])) : [];
		if (!this.#paused) this.#down.clear();
	}
}
