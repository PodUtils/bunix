// SPDX-License-Identifier: 0BSD
// What the user does with keyboard and mouse, on its way to the guest, in its
// order. It waits in three cases:
// - a paste needs its text in the guest first;
// - a machine that gets a new worker takes nothing for a second or two;
// - Linux has queues for the mouse, for the keyboard, and for touch and pen.
//   A busy X
//   server reads one before the other, and then a letter lands where the user
//   was before the click. And a queue has room for some 15 keys only. So the
//   line asks for a sign that X has taken what was sent (`sync`).

import type { Hid } from "./hid.ts";
import type { DisplayId, ToGuest } from "./protocol.ts";

export type Input = ToGuest | Hid
	/** Another window of the browser has the user: the program on this display gets the keys. */
	| { t: "front"; display: DisplayId; click: boolean };
/** The queues of Linux: X can read one before another. */
const lane = (t: Input["t"] | "paste" | "then") => (t === "key" || t === "paste" ? "key" : t === "button" ? "button" : t === "touch" || t === "pen" || t === "front" ? "hid" : null);

type Button = Extract<ToGuest, { t: "button" }>;
export type InputCheck = "input" | "client" | Button;

/** No paste event after the keys: the clipboard is empty, or the browser does not send one here. */
const EVENT_MS = 400;
/** The answer for a paste event does not come: more than all waits behind it together. */
const ANSWER_MS = 8000;
/** Tell the user when this many input events are waiting. */
const BACKLOG = 1000;
/** So many keys and buttons go out before the line asks for a sign, and so many at most without one. */
const ASK = 8, FULL = 16;
/**
 * What the user types waits for the program that got the last click. A button
 * pressed on another window, or a key for the window manager, does not wait
 * for it. But with letters before it, only after this time: they could still
 * come to the wrong place there. After that has happened once, it takes the
 * shorter time until a program answers again.
 */
const HANG_MS = 3000, HANG_AGAIN_MS = 200;
/** Alt and Super: with them a key can be for the window manager. */
const FOR_WM = new Set([56, 125, 126]);
/** Shift, Ctrl, Alt and AltGr, Super, on both sides. */
const MODIFIERS = new Set([42, 54, 29, 97, 56, 100, 125, 126]);

/** What the page does when the input before it is on its way. */
interface Then {
	t: "then";
	fn: () => void;
}

/** The press of a key that waits for its text. */
interface Paste {
	t: "paste";
	code: number;
	/** Whether the guest gets the press; null: not known yet. */
	go: boolean | null;
	/** Its paste event came. */
	event: boolean;
	install?: (signal: AbortSignal) => Promise<boolean>;
	attempt?: AbortController;
	/** The active client handled the copy keys that preceded this paste. */
	ready?: boolean;
	timer: ReturnType<typeof setTimeout>;
}

export class InputLine {
	#post: (m: Input) => void;
	#waiting: () => void;
	#line: (Input | Paste | Then)[] = [];
	#paused = false;
	#sync: (check: InputCheck) => Promise<boolean | void> | null;
	#button: Button | null = null;
	/** Input of one lane that X did not take yet as far as we know: never of two. */
	#open = 0;
	#kind: ReturnType<typeof lane> = "key";
	/** A finger, a pen or another window can have moved the place where a letter goes. */
	#touched = false;
	/** The same, and the question for it is on its way. */
	#asksTouched = false;
	#escape: (at: { x: number; y: number } | null) => void;
	#hang: ReturnType<typeof setInterval> | undefined;
	/** The question waits for longer than HANG_MS. */
	#late = false;
	/** The user went on without a program, and none has answered since. */
	#left = false;
	/** The last way out that was tried in this question. */
	#tried: Input | Paste | Then | null = null;
	/** The last place of the pointer that was posted, in pixels of the screen. */
	#at = { x: 0, y: 0 };
	#asking = false;
	/** A paste shortcut went out. Later input waits until the guest has handled it. */
	#pasting = false;
	/** Counts the connections, for a sign that comes late. */
	#link = 0;
	/** Modifiers that the guest has down: those that were posted, not those that wait. */
	#down = new Set<number>();

	/**
	 * `waiting` reports a long queue. `sync` resolves when X has taken the posted
	 * input: true if a program said so too. `escape`: the user presses a button at this place, or (null) a key
	 * for the window manager. If that is not for the program that `sync` waits
	 * for, `sync` resolves now.
	 */
	constructor(post: (m: Input) => void, waiting: () => void = () => {}, sync: (check: InputCheck) => Promise<boolean | void> | null = () => null, escape: (at: { x: number; y: number } | null) => void = () => {}) {
		this.#post = post;
		this.#waiting = waiting;
		this.#sync = sync;
		this.#escape = escape;
	}

	#answered(): void {
		this.#asking = this.#asksTouched = this.#late = false;
		clearInterval(this.#hang);
	}

	/** What the user does now can be a way out of a program that hangs. */
	#wayOut(): void {
		if (!this.#asking || this.#paused) return;
		let letters = false, at = this.#at, forWm = [...FOR_WM].some((c) => this.#down.has(c)), out: { at: typeof at | null; m: Input; letters: boolean } | null = null;
		for (const m of this.#line) {
			if (m.t === "move") at = m.pixel ?? at;
			else if (m.t === "key" && FOR_WM.has(m.code)) forWm = m.down;
			else if (m.t === "button" && m.down) out = { at, m, letters };
			else if (m.t === "key" && m.down && forWm) out = { at: null, m, letters };
			else letters ||= m.t === "key" || m.t === "paste";
		}
		if (!out || out.m === this.#tried || (out.letters && !this.#late)) return;
		this.#tried = out.m;
		this.#left = true;
		this.#escape(out.at);
	}

	#ask(before?: Paste): void {
		if (this.#asking) return;
		const n = this.#open, link = this.#link, pasting = this.#pasting;
		const touched = this.#touched, button = this.#button, p = this.#sync(button ?? (before || pasting || touched || this.#kind === "button" ? "client" : "input"));
		this.#touched = false;
		this.#asksTouched = touched;
		if (!p) {
			if (before) before.ready = true;
			this.#open = 0;
			this.#button = null;
			this.#pasting = false;
			return;
		}
		this.#asking = true;
		// Again and again: the guest can still be busy with X itself, and then has nothing to say yes to.
		this.#hang = setInterval(() => {
			this.#late = true;
			this.#tried = null;
			this.#wayOut();
		}, this.#left ? HANG_AGAIN_MS : HANG_MS);
		this.#tried = null;
		void p.then((program) => {
			if (link !== this.#link) return;
			this.#answered();
			if (program) this.#left = false;
			this.#open -= n;
			if (before) before.ready = true;
			if (button === this.#button) this.#button = null;
			if (pasting) this.#pasting = false;
			this.#go();
		}, () => {
			if (link !== this.#link) return;
			if (touched) this.#touched = true;
			// The agent disconnected. Its replacement must confirm the same outstanding input.
			this.#answered();
			this.#go();
		});
	}

	/** This one must wait for X. */
	#early(m: Input | Paste | Then): boolean {
		if (this.#button) {
			this.#ask();
			if (this.#button) return true;
		}
		if (this.#pasting && m.t !== "release" && !(m.t === "key" && !m.down)) {
			this.#ask();
			if (this.#pasting) return true;
		}
		const kind = lane(m.t);
		// Leave room for the release. A short tap must not repeat while its release waits for an answer.
		const limit = m.t === "paste" || ((m.t === "key" || m.t === "button") && m.down) ? FULL - 1 : FULL;
		if (!this.#open || !kind || (kind === this.#kind && this.#open < limit)) return false;
		this.#ask();
		return this.#open > 0;
	}

	#out(m: Input): void {
		if (m.t === "key" && MODIFIERS.has(m.code)) this.#down[m.down ? "add" : "delete"](m.code);
		if (m.t === "release") this.#down.clear();
		if (m.t === "move") this.#at = m.pixel ?? this.#at;
		this.#post(m);
		const kind = lane(m.t);
		if (kind) {
			this.#open++;
			this.#kind = kind;
			// Ask early, so that the sign is there before the user does the next thing.
			if (m.t === "button") this.#button = m;
			if (m.t === "touch" || m.t === "pen" || m.t === "front") this.#touched = true;
			if (this.#open >= ASK || m.t === "button" || m.t === "front" || (m.t === "touch" && !m.points.length) || (m.t === "pen" && !m.tip)) this.#ask();
		} else if (m.t === "move" && this.#open && this.#kind === "key") this.#ask();
	}

	send(m: Input): void {
		if (!this.#paused && !this.#line.length && !this.#early(m)) return this.#out(m);
		// Of a way of the pointer only the end counts.
		const last = this.#line.at(-1);
		if (m.t === "move" && last?.t === "move") this.#line.pop();
		else if (m.t === "scroll" && last?.t === "scroll") {
			this.#line.pop();
			m = { t: "scroll", up: last.up + m.up, right: last.right + m.right };
		} else if (m.t === "touch" && last?.t === "touch" && m.points.length === last.points.length && m.points.every((p, i) => p.id === last.points[i]!.id)) this.#line.pop();
		if (this.#line.length === BACKLOG) this.#waiting();
		this.#line.push(m);
		this.#go();
		this.#wayOut();
	}

	/** Something of this kind still waits. */
	has(t: Input["t"]): boolean {
		return this.#line.some((m) => m.t === t);
	}

	/** Call this when all input until now is on its way to the guest. */
	then(fn: () => void): void {
		if (!this.#paused && !this.#line.length) return fn();
		this.#line.push({ t: "then", fn });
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
	pasteEvent(): ((answer: boolean | ((signal: AbortSignal) => Promise<boolean>)) => void) | null {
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
				if (!m.install || m.attempt) return;
				if (!m.ready || this.#open || this.#pasting) this.#ask(m);
				if (!m.ready || this.#open || this.#pasting) return;
				const attempt = m.attempt = new AbortController();
				const finish = (go: boolean) => {
					if (!attempt.signal.aborted) this.#answer(m, go);
				};
				void m.install(attempt.signal).then(finish, () => finish(false));
				return;
			}
			if (this.#early(m)) return;
			this.#line.shift();
			if (m.t === "then") m.fn();
			// Without its press, the release of the key says nothing to the guest.
			else if (m.t !== "paste") this.#out(m);
			else if (m.go) {
				this.#pasting = !!m.install;
				this.#out({ t: "key", code: m.code, down: true });
			}
		}
	}

	/** The guest takes nothing until resume(). */
	pause(): void {
		if (this.#paused) return;
		this.#paused = true;
		// A clipboard write on the old worker may fail while the save is still in progress.
		const first = this.#line[0];
		if (first?.t === "paste" && first.attempt) {
			first.attempt.abort();
			delete first.attempt;
		}
		// The guest lets go of all keys when it comes back. What it had down goes down again first.
		this.#line.unshift(...[...this.#down].map((code): ToGuest => ({ t: "key", code, down: true })));
		this.#down.clear();
	}

	resume(): void {
		if (!this.#paused) return;
		this.#paused = false;
		this.#go();
	}

	/** Keep input for the same machine across a worker change. Closing the view ends the queue. */
	clear(reconnect = true): void {
		const keep = reconnect && this.#paused;
		this.#link++;
		// X's queues can be in the snapshot. The new agent must confirm their input.
		if (!keep) this.#open = 0;
		// Restoring the input device releases the old worker's held buttons.
		if (!keep || this.#button?.down) this.#button = null;
		// The new agent must ask the program too.
		if (keep && this.#asksTouched) this.#touched = true;
		this.#answered();
		this.#line = this.#line.filter((m) => {
			if (m.t !== "paste") return keep;
			if (keep && !m.event) return true;
			clearTimeout(m.timer);
			m.attempt?.abort();
			delete m.attempt;
			if (!keep || m.go === false) return false;
			// A queued installer holds the browser's text. Installing it again is safe because the shortcut is still here.
			if (m.install) {
				m.go = null;
				m.ready = false;
			}
			return !!m.install || m.go === true;
		});
		if (!keep) {
			this.#down.clear();
			this.#pasting = false;
		}
	}
}
