// SPDX-License-Identifier: 0BSD
// Fingers and a pen, from the events of the browser to the devices of the agent
// (guest/hid.c). Until X has such a device, they stay with the mouse: the
// browser makes clicks of a touch. And the wheel, in small steps.

import type { Agent } from "./agent.ts";
import type { Hid } from "./hid.ts";
import type { Input } from "./line.ts";

type Place = { x: number; y: number };
type Pen = Extract<Hid, { t: "pen" }>;
const FINGERS = 10;
/** One click of a wheel in pixels, as Chromium reports it on Windows. */
const WHEEL_STEP = 100;
/** The bits of PointerEvent.buttons: the tip, the button at the side, the eraser. */
const TIP = 1, SIDE = 2, ERASER = 32;

export class Touch {
	#agent: Pick<Agent, "takes">;
	#place: (e: MouseEvent) => Place | null;
	/** `use`: the user does something, and does not only move over the screen. */
	#send: (m: Input, use: boolean) => void;
	/** By the number that the browser gives them; ours are 0 to 9. */
	#fingers = new Map<number, Place & { id: number }>();
	#pen: Pen | null = null;
	/** Parts of a step that did not go out yet. */
	#rest = { up: 0, right: 0 };

	/** `place`: where on the picture an event is, 0 to 1. */
	constructor(agent: Pick<Agent, "takes">, place: (e: MouseEvent) => Place | null, send: (m: Input, use: boolean) => void) {
		this.#agent = agent;
		this.#place = place;
		this.#send = send;
	}

	/**
	 * False: this event belongs to the mouse. `there`: the finger is on the
	 * screen, or the pen is near it.
	 */
	event(e: PointerEvent, there: boolean): boolean {
		return e.pointerType === "touch" ? this.#finger(e, there) : e.pointerType === "pen" && this.#penAt(e, there);
	}

	#finger(e: PointerEvent, there: boolean): boolean {
		const had = this.#fingers.get(e.pointerId), at = this.#place(e);
		// A finger that began as the mouse stays the mouse.
		if (!had && !(e.type === "pointerdown" && this.#agent.takes("touch") && at && this.#fingers.size < FINGERS)) return false;
		if (!there) this.#fingers.delete(e.pointerId);
		else if (at) {
			let id = had?.id ?? 0;
			if (!had) for (const ids = new Set([...this.#fingers.values()].map((f) => f.id)); ids.has(id);) id++;
			this.#fingers.set(e.pointerId, { id, ...at });
		}
		this.#send({ t: "touch", points: [...this.#fingers.values()] }, true);
		return true;
	}

	#penAt(e: PointerEvent, there: boolean): boolean {
		// It comes after each line. The pen is still over the screen.
		if (e.type === "lostpointercapture" && this.#pen && !this.#pen.tip) return true;
		// It can become a pen where it is over the screen or comes down, and not in the middle of a line that the mouse draws.
		// The device went away while the pen was over the screen: the next line is one of the mouse, and not lost.
		if (this.#pen && !this.#pen.tip && !this.#agent.takes("pen")) this.#pen = null;
		// A line that began as one of the pen goes on, also while a new worker comes.
		if (!this.#pen && (!this.#agent.takes("pen") || !there || (e.buttons && e.type !== "pointerdown"))) return false;
		// The browser puts the points of one picture together: a line needs each of them.
		const all = e.type === "pointermove" ? e.getCoalescedEvents() : [];
		for (const p of all.length ? all : [e]) {
			const at = this.#place(p);
			if (!at) continue;
			const tip = there && !!(p.buttons & (TIP | ERASER));
			this.#pen = { t: "pen", near: there, tip, button: !!(p.buttons & SIDE), eraser: !!(p.buttons & ERASER), ...at, pressure: p.pressure, tiltX: p.tiltX, tiltY: p.tiltY };
			this.#send(this.#pen, tip);
		}
		if (!there) this.#pen = null;
		return true;
	}

	/** Turns of the wheel, or of two fingers on a touchpad. */
	wheel(e: WheelEvent): void {
		const step = (k: "up" | "right", d: number) => {
			const v = this.#rest[k] + (e.deltaMode === 1 ? d * 33 : e.deltaMode === 2 ? d * 800 : d) * 120 / WHEEL_STEP, n = Math.trunc(v);
			this.#rest[k] = v - n;
			return n;
		};
		const up = step("up", -e.deltaY), right = step("right", e.deltaX);
		if (up || right) this.#send({ t: "scroll", up, right }, true);
	}

	/** What is on the screen now, for a guest that did not hear of the last page, or of its end. */
	now(): Hid[] {
		return [{ t: "touch", points: [...this.#fingers.values()] }, this.#pen ?? { t: "pen", near: false, tip: false, button: false, eraser: false, x: 0, y: 0, pressure: 0, tiltX: 0, tiltY: 0 }];
	}

	/** The devices went away with the agent: X let go of all. What comes next belongs to the mouse, until there are new ones. */
	forget(): void {
		this.#fingers.clear();
		this.#pen = null;
	}

	/** The page lost the focus or the machine: nothing stays on the screen. */
	letGo(): void {
		if (this.#fingers.size) {
			this.#fingers.clear();
			this.#send({ t: "touch", points: [] }, false);
		}
		if (this.#pen) this.#send({ ...this.#pen, near: false, tip: false, button: false, eraser: false, pressure: 0 }, false);
		this.#pen = null;
	}
}
