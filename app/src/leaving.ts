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

import type { App } from "./main.ts";

const BEFORE_MS = 900, HIDE_MS = 450;

export function saveAtTheEnd(app: Pick<App, "session" | "typed" | "setup">): void {
	const goOn = () => {
		for (const t of ["keydown", "pointerdown"]) removeEventListener(t, goOn, true);
		app.session?.machine?.goOn();
	};
	addEventListener("beforeunload", (e) => {
		const s = app.session;
		// Only the home is on the drive (incomplete.ts), so there is something to lose.
		if (s?.without.length) return e.preventDefault();
		const saved = !s || s.saveNow(BEFORE_MS);
		// Something would be lost, so the browser asks the user if the page can go:
		// * What somebody typed or pasted waits still, because Linux could not take it yet. It is in no save.
		// * The save is not in its file yet: the first one, much memory, or a slow drive. It comes to its end while the browser asks.
		// * There is only the save that Linux came from, and a program has gone on by itself since then.
		// The steps of setup are on the disk, and it goes on there. A browser asks only somebody who has clicked or typed on the page.
		// No question is no promise. A save that is written but not proven yet stays after a closed or killed tab, but two things can still
		// make it useless: a power cut within about a second, or wrong bytes on the drive. The next visit finds that out, and starts from the disk.
		if (app.typed.waits || !saved && s!.unsaved && !s!.machine?.written && !app.setup.busy) e.preventDefault();
		for (const t of ["keydown", "pointerdown"]) addEventListener(t, goOn, true);
	});
	addEventListener("pagehide", () => void app.session?.saveNow(HIDE_MS));
	// The browser opens a file that is dropped where nobody takes it, and this page with its Linux would be gone.
	// It does not forbid the drop: a later listener can still take the file.
	for (const t of ["dragover", "drop"] as const) addEventListener(t, (e) => {
		if (e.dataTransfer?.types.includes("Files") && !(e.target instanceof HTMLInputElement)) e.preventDefault();
	});
	// The browser kept the page, and the user comes back to it.
	addEventListener("pageshow", (e) => { if (e.persisted) goOn(); });
}
