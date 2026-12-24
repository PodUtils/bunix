// SPDX-License-Identifier: 0BSD
// The page ends: the tab or the window closes, the page loads again, or the
// user goes to another address. The machine is saved here, and the next visit
// goes on at this moment. A browser waits about 1 s for "beforeunload" and
// 0.5 s for "pagehide".
//
// Between the two the page can live for seconds, while the next address
// answers. Linux stands still in this time: what it writes to its disk now
// would make the save useless. The browser does not say if the user stays. So
// Linux goes on with the next key or click, or after some seconds
// (STILL_HERE in mem/src/machine.ts).

import type { Session } from "./session.ts";

const BEFORE_MS = 900, HIDE_MS = 450;

export function saveAtTheEnd(session: () => Session | null): void {
	const goOn = () => {
		for (const t of ["keydown", "pointerdown"]) removeEventListener(t, goOn, true);
		session()?.machine?.goOn();
	};
	addEventListener("beforeunload", (e) => {
		const s = session();
		if (!s) return;
		// The save is not in its file yet: the first one, much memory, or a slow drive. The browser asks the user if the page can go, and the save
		// comes to its end in this time. It asks only somebody who typed in Linux.
		// No question is no promise. A save that is written but not proven yet stays after a closed or killed tab, but two things can still
		// make it useless: a power cut within about a second, or wrong bytes on the drive. The next visit finds that out, and starts from the disk.
		if (!s.saveNow(BEFORE_MS) && s.unsaved && !s.machine?.written) e.preventDefault();
		for (const t of ["keydown", "pointerdown"]) addEventListener(t, goOn, true);
	});
	addEventListener("pagehide", () => void session()?.saveNow(HIDE_MS));
	// The browser opens a file that is dropped where nobody takes it, and this page with its Linux would be gone.
	// It does not forbid the drop: a later listener can still take the file.
	for (const t of ["dragover", "drop"] as const) addEventListener(t, (e) => {
		if (e.dataTransfer?.types.includes("Files") && !(e.target instanceof HTMLInputElement)) e.preventDefault();
	});
	// The browser kept the page, and the user comes back to it.
	addEventListener("pageshow", (e) => { if (e.persisted) goOn(); });
}
