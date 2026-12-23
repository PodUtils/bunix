// SPDX-License-Identifier: 0BSD
// The page ends: the tab or the window closes, or the page loads again. The
// machine is saved here, and the next visit goes on at this moment. A browser
// waits about 1 s for "beforeunload" and 0.5 s for "pagehide".

import type { Session } from "./session.ts";

const BEFORE_MS = 900, HIDE_MS = 450;

export function saveAtTheEnd(session: () => Session | null): void {
	addEventListener("beforeunload", (e) => {
		const s = session();
		if (!s) return;
		// Not all of it is on the drive: the first save, much memory, or a slow drive. The browser asks the user if the page can go, and the save
		// comes to its end in this time. It asks only somebody who typed in Linux.
		if (!s.saveNow(BEFORE_MS) && s.unsaved) e.preventDefault();
		// The user stays, because of this question or that of another tab.
		setTimeout(() => s.machine?.goOn(), 1500);
	});
	addEventListener("pagehide", () => void session()?.saveNow(HIDE_MS));
	// The browser kept the page, and the user comes back to it.
	addEventListener("pageshow", (e) => { if (e.persisted) session()?.machine?.goOn(); });
}
