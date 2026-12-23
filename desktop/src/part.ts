// SPDX-License-Identifier: 0BSD
// The desktop as a part of the page (app/src/desktop.ts loads this module at
// the first click on "Start desktop"). It starts the units in the guest,
// shows the picture, and joins the two again after each new start of the
// kernel's worker.

import type { DesktopHost, DesktopPart } from "../../app/src/desktop.ts";
import type { Machine } from "../../mem/src/machine.ts";
import { guessLayout } from "./keys.ts";
import { Panel } from "./panel.ts";
import { DesktopView } from "./view.ts";
import { words } from "./words.ts";

/** The script of the image (image/files/usr/lib/podos/web-desktop). */
const SCRIPT = "/usr/lib/podos/web-desktop";
/** The desktop is there when the window manager has drawn: after the first picture, and quiet for this long. */
const QUIET_MS = 400;

class Part implements DesktopPart {
	#view: DesktopView | null = null;
	#panel: Panel | null = null;
	#host: DesktopHost | null = null;
	#machine: Machine | null = null;
	#off = new AbortController();

	async start(host: DesktopHost): Promise<void> {
		this.stop();
		this.#off = new AbortController();
		this.#host = host;
		const m = host.session.machine;
		if (!m) throw new Error("the machine does not run");
		this.#machine = m;
		const box = document.createElement("div");
		Object.assign(box.style, { position: "relative", width: "100%", height: "100%" });
		host.box.replaceChildren(box);
		const screen = document.createElement("div");
		Object.assign(screen.style, { position: "absolute", inset: "0" });
		box.append(screen);
		const view = this.#view = new DesktopView(screen), panel = this.#panel = new Panel(box, view), signal = this.#off.signal;
		view.addEventListener("refused", () => panel.problem(words.otherVersion), { signal });
		// A new worker of the kernel: after a give-back of memory, or after sleep.
		m.addEventListener("state", (e) => {
			if ((e as CustomEvent<string>).detail === "running") void this.#join();
			else view.pause();
		}, { signal });
		view.onUse = () => host.session.touched();
		void guessLayout().then((l) => panel.layout(l));
		await this.#join();
		await this.#run();
	}

	async #join(): Promise<void> {
		const c = new MessageChannel();
		await this.#machine!.ask("desktop", c.port2, [c.port2]);
		this.#view?.connect(c.port1);
	}

	/** Start the units, or find them running (a machine that came back from its file). */
	async #run(): Promise<void> {
		const m = this.#machine!, view = this.#view!, panel = this.#panel!, before = m.stats?.image?.netBytes ?? 0;
		if ((await m.exec({ file: SCRIPT, args: ["status"] })).exitCode === 0 && view.screen) return this.#ready();
		panel.steps("system");
		const count = setInterval(() => panel.fetched(Math.round(((m.stats?.image?.netBytes ?? before) - before) / 1e6)), 500);
		const first = firstScreen(view, this.#off.signal).then(() => panel.steps("windows"));
		first.catch(() => {});
		try {
			panel.steps("screen");
			const r = await m.exec({ file: SCRIPT, args: ["start"] });
			if (r.exitCode !== 0) throw new Error(`${SCRIPT} start: exit ${r.exitCode}: ${r.stderr.trim().slice(-300)}`);
			await first;
			await quiet(view, QUIET_MS);
			this.#ready();
		} finally {
			clearInterval(count);
		}
	}

	#ready(): void {
		this.#panel!.ready();
		this.#view!.box.focus();
		// The X server ended, by a fault or by the menu of the desktop.
		this.#view!.addEventListener("screen", (e) => {
			if (!(e as CustomEvent).detail) void this.#gone();
		}, { signal: this.#off.signal });
	}

	/** A short gap is a change of the mode. */
	async #gone(): Promise<void> {
		for (let i = 0; i < 20; i++) {
			await new Promise((r) => setTimeout(r, 250));
			if (this.#view?.screen !== null || this.#machine?.state !== "running") return;
		}
		this.#panel!.problem(words.ended, () => void this.#run().catch(() => this.#panel?.problem(words.failed)));
	}

	show(visible: boolean): void {
		if (visible) {
			this.#view?.resize();
			this.#view?.box.focus();
		}
	}

	stop(): void {
		this.#off.abort();
		this.#panel?.close();
		this.#view?.close();
		this.#view = this.#panel = this.#machine = null;
		this.#host?.box.replaceChildren();
		this.#host = null;
	}
}

/** Resolves at the first picture, or rejects at the end of the part. A change of the size later is not a start. */
function firstScreen(view: DesktopView, signal: AbortSignal): Promise<void> {
	return new Promise((done, no) => {
		if (view.screen) return done();
		const off = new AbortController();
		view.addEventListener("screen", (e) => {
			if (!(e as CustomEvent).detail) return;
			off.abort();
			done();
		}, { signal: off.signal });
		signal.addEventListener("abort", () => {
			off.abort();
			no(new Error("the desktop was closed"));
		}, { once: true, signal: off.signal });
	});
}

/** Resolves when nothing was drawn for `ms`, or after 20 seconds. */
async function quiet(view: DesktopView, ms: number): Promise<void> {
	let last = performance.now();
	const end = last + 20_000, old = view.onDraw;
	view.onDraw = (r, at) => {
		last = at;
		old?.(r, at);
	};
	while (performance.now() - last < ms && performance.now() < end) await new Promise((r) => setTimeout(r, 50));
	view.onDraw = old;
}

export default new Part();
