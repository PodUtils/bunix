// SPDX-License-Identifier: 0BSD
import type { NetConnection, NetConnectionEvents } from "./unkernel.ts";

/** A connection that is refused: the guest hears it after connect() returned, and not after destroy(). */
export function refused(ev: Pick<NetConnectionEvents, "onClose">, error: Error): NetConnection {
	let gone = false;
	queueMicrotask(() => { if (!gone) ev.onClose(error); });
	return { write() {}, end() {}, destroy() { gone = true; }, pause() {}, resume() {}, buffered: 0 };
}
