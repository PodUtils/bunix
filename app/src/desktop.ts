// SPDX-License-Identifier: 0BSD
// The place for a desktop beside the terminal. The desktop is a part of its
// own: a release that has it names its module, and only then the
// page shows the button "Start desktop". The page loads the module at the
// first click.

import type { App } from "./main.ts";
import { contentPath, part } from "./release.ts";
import type { Session } from "./session.ts";
import { ask, el, notice } from "./ui.ts";
import { words } from "./words.ts";

/** What the module exports as its default. */
export interface DesktopPart {
	/** Show the desktop in `box`, and start in the guest what is not running yet. */
	start(host: DesktopHost): Promise<void>;
	/** The user sees the terminal, or the desktop again: then it gets the keys. */
	show(visible: boolean): void;
	/** The machine ended. The part drops all that belongs to it. */
	stop(): void;
}

export interface DesktopHost {
	/** An empty element with the size of the page. The part owns its content. */
	box: HTMLElement;
	/** The session, with the machine and its events. */
	session: Session;
	/** Full screen, or back: one mode for the terminal and the desktop (immersive.ts). */
	full(): Promise<void>;
	/** The keys of the PC come to the page, also those that a browser keeps for itself. */
	allKeys(): boolean;
}

export class DesktopSlot {
	readonly #app: App;
	#part: DesktopPart | null = null;
	/** The place of that module: a machine with another release has another one. */
	#from = "";
	#running = false;
	#visible = false;
	/** A start that runs: a second click does not make another one. */
	#starting: Promise<void> | null = null;

	constructor(app: App) {
		this.#app = app;
		el("m-desktop").onclick = () => void this.toggle().catch((e: Error) => {
			app.note(`desktop: ${e.message}`);
			notice("desktop", words.desktopFailed);
			this.#show(false);
		});
	}

	/** A new machine: the desktop of the old one is gone. */
	reset(): void {
		if (this.#running) this.#part?.stop();
		this.#running = false;
		this.#show(false);
		el("m-desktop").hidden = !this.#app.session?.system.desktop || this.#app.session.without.length > 0;
	}

	#show(v: boolean): void {
		this.#visible = v;
		el("desktop").hidden = !v;
		el("term").hidden = v;
		el("m-desktop").textContent = v ? "Terminal" : this.#running ? "Desktop" : "Start desktop";
		if (this.#running) this.#part?.show(v);
		if (!v) this.#app.screen?.focus();
	}

	/** The keys go to what the user sees. */
	focus(): void {
		if (this.#visible) this.#part?.show(true);
		else this.#app.screen?.focus();
	}

	toggle(): Promise<void> {
		return this.#starting ??= this.#toggle().finally(() => { this.#starting = null; });
	}

	async #toggle(): Promise<void> {
		const session = this.#app.session, d = session?.system.desktop;
		if (!d || !session) return;
		if (this.#visible || this.#running) return this.#show(!this.#visible);
		if (session.memoryMiB < d.memoryMiB) {
			if (await ask("The desktop needs more memory", `It needs ${d.memoryMiB} MB, and your Linux has ${session.memoryMiB} MB. To get more, your Linux has to restart. Your open programs will close, and your files stay.`, "Choose memory")) await this.#app.menu.memory(d.memoryMiB);
			return;
		}
		const from = contentPath(d.part, d.module);
		if (this.#from !== from) {
			// The service worker gives the kept copy, whose hash was compared.
			await this.#app.content.keep(part(session.release, d.part));
			this.#part = (await import(new URL(from, this.#app.page).href) as { default: DesktopPart }).default;
			this.#from = from;
			if (this.#app.session !== session) return;
		}
		this.#running = true;
		this.#show(true);
		try {
			const full = this.#app.menu.immersive;
			await this.#part!.start({ box: el("desktop"), session, full: () => full.toggle(), allKeys: () => full.allKeys });
		} catch (e) {
			this.#running = false;
			throw e;
		}
	}
}
