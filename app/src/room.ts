// SPDX-License-Identifier: 0BSD
// Linux says "no space left" when its own drive is full, and also when the
// browser gives the site no more room or the limit of the user is reached.
// The help differs, so the session keeps what the disk has said.

import type { DiskReport } from "../../disk/src/control.ts";

/** A word of the disk about its room. A page without drive limits sends none: then the drive of Linux itself was full. */
export interface LimitNote {
	what: string;
	state: "reached" | "full" | "ok" | "refused";
}

/** "full": the browser gives no more room. "reached": the limit that the user has set. */
export type Short = "full" | "reached";

export class Room {
	#now: Short | null = null;
	#seen: Short | null = null;
	note(n: LimitNote): void {
		if (n.what !== "limit" || n.state === "refused") return;
		this.#now = n.state === "ok" ? null : n.state;
		if (this.#now) this.#seen = this.#now;
	}

	/** Why there was no room since the last call. Null: the drive of Linux itself. */
	take(): Short | null {
		const x = this.#now ?? this.#seen;
		this.#seen = null;
		return x;
	}
}

const rooms = new WeakMap<EventTarget, Room>();
/** The room of a session. Call it when the session begins: what the disk said before the first call is not known. */
export function roomOf(session: EventTarget): Room {
	let room = rooms.get(session);
	if (!room) {
		rooms.set(session, room = new Room());
		session.addEventListener("storage", (e) => void room!.note((e as CustomEvent<LimitNote>).detail));
	}
	return room;
}

/** Relay the disk worker's space report to this session. */
export function reportRoom(session: EventTarget, report: DiskReport): void {
	if (report.type !== "space") return;
	const detail: LimitNote = { what: "limit", state: report.state === "ok" ? "ok" : report.limit ? "reached" : "full" };
	session.dispatchEvent(new CustomEvent("storage", { detail }));
}
