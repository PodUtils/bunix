// SPDX-License-Identifier: 0BSD
// The browser windows of programs in the page of a machine. One for each
// session: main.ts makes it, and it ends with the session.

import type { App } from "../main.ts";
import type { Session } from "../session.ts";
import { el, notice } from "../ui.ts";
import { surfaceInfo } from "./data.ts";
import type { Surface } from "./desktop.ts";
import { WindowOwner } from "./owner.ts";
import { ProgramVisibility } from "./visibility.ts";
import { words } from "./words.ts";

/** Open a surface in a click, and say it if the browser refuses. */
export function openSurface(owner: WindowOwner, s: Surface): boolean {
	const r = owner.open(s);
	if ("window" in r) return true;
	notice("window", words[r.error], r.error === "blocked" ? [{ text: words.open, run: () => void openSurface(owner, s) }] : []);
	return false;
}

/** Resolves when Linux runs. A machine that sleeps wakes up; one that is off starts when the user says so. */
function running(session: Session): Promise<void> {
	return new Promise((done, no) => {
		const off = new AbortController(), look = () => {
			if (session.state === "asleep") void session.wake();
			if (session.state !== "running" && session.state !== "gone") return;
			off.abort();
			if (session.state === "running") done();
			else no(new Error("the session ended"));
		};
		session.addEventListener("state", look, { signal: off.signal });
		look();
	});
}

export { heldByWindow } from "./owner.ts";

export function programWindows(app: App, session: Session): WindowOwner | null {
	if (!session.system.desktop) return null;
	const choice = session.system.features?.["program-windows"];
	const selected = session.record.features;
	if (selected && !selected.includes("desktop")) return null;
	if (choice && !(selected?.includes("program-windows") ?? choice.recommended)) return null;
	const { claim } = app, view = session.o.host.view;
	const owner: WindowOwner = new WindowOwner({
		base: app.page, machine: session.record.id,
		held: () => !!claim?.held && app.claim === claim && app.session === session && session.state !== "gone",
		async desktop() {
			await running(session);
			const d = await app.desktop.programs();
			if (d) d.onWish = (s) => openSurface(owner, s);
			return d;
		},
		current: () => app.desktop.running,
		onDesktop: () => {
			if (el("desktop").hidden) void app.desktop.toggle().catch((e: Error) => app.note(e.message));
			notice("window", words.noDisplay);
		},
		address: (file) => app.desktop.address(file),
		visibility: (any) => { if (view instanceof ProgramVisibility) view.programs(any); },
		asks: (s) => notice("window", words.asks(surfaceInfo(s.info())?.title ?? ""), [{ text: words.show, run: () => void openSurface(owner, s) }]),
	});
	session.addEventListener("state", () => {
		if (session.state !== "gone") return;
		owner.close();
		// This page is inside of the window of a program, and another one has the machine now.
		if (parent !== window) setTimeout(() => window.frameElement?.remove(), 5000);
	});
	return owner;
}
