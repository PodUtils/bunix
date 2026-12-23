// SPDX-License-Identifier: 0BSD
import { SAVES } from "./plan.ts";

/** Quiet time for park and traffic time for a save that lets the guest continue. */
export class SaveActivity {
	quietSince: number | null = null;
	networkSince: number | null = null;
	#lastFrameAt = -Infinity;

	sample(now: number, moved: boolean, busy: boolean, sessions: number, ready: boolean): void {
		if (busy || moved || sessions) this.quietSince = null;
		else this.quietSince ??= now;
		// Keep the start of a transfer across short gaps between batches of frames.
		if (!ready || sessions || now - this.#lastFrameAt >= SAVES.quietVisible) this.networkSince = null;
		if (moved && ready && !sessions) {
			this.networkSince ??= now;
			this.#lastFrameAt = now;
		}
	}
}
