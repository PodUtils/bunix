// SPDX-License-Identifier: 0BSD
// The desktop as a part of the page (app/src/desktop.ts loads this module at
// the first click on "Start desktop"). It starts the units in the guest,
// shows the picture, and joins the two again after each new start of the
// kernel's worker.

import type { DesktopHost, DesktopPart } from "../../app/src/desktop.ts";
import type { Machine } from "../../mem/src/machine.ts";
import { guessLayout } from "./keys.ts";
import { Panel } from "./panel.ts";
import { Programs } from "./programs.ts";
import { Surfaces } from "./surfaces.ts";
import { DesktopView } from "./view.ts";
import { words } from "./words.ts";

/** The script of the image (feature/desktop/files/usr/lib/podos/web-desktop). */
const SCRIPT = "/usr/lib/podos/web-desktop";
/** The desktop is there when the window manager has drawn: after the first picture, and quiet for this long. */
const QUIET_MS = 400;
/** The units run, so the picture must come. */
const PICTURE_MS = 30_000;
/** A change of the size takes the picture away for a moment. Without one for this long, the X server has ended. */
const GONE_MS = 5000;

/** One desktop on the page, from its start to its end. Nothing of it touches the next one. */
class Shown {
	readonly view: DesktopView;
	readonly panel: Panel;
	readonly surfaces: Surfaces;
	#programs: Programs;
	#host: DesktopHost;
	#m: Machine;
	#off = new AbortController();
	/** The join with the worker that runs now, and the number of that worker. */
	#joined: Promise<void> | null = null;
	#worker = 0;
	#gone: ReturnType<typeof setTimeout> | undefined;
	#up = false;

	constructor(host: DesktopHost, m: Machine) {
		this.#host = host;
		this.#m = m;
		const box = document.createElement("div"), screen = document.createElement("div"), signal = this.#off.signal;
		Object.assign(box.style, { position: "relative", width: "100%", height: "100%" });
		Object.assign(screen.style, { position: "absolute", inset: "0" });
		box.append(screen);
		host.box.replaceChildren(box);
		this.view = new DesktopView(screen, { frame: box });
		this.panel = new Panel(box, this.view);
		this.#programs = new Programs(this.view);
		this.surfaces = new Surfaces(this.#programs);
		this.panel.elsewhere = (n) => this.surfaces.note(n);
		let inputWaiting = false;
		const wake = () => {
			if (host.session.state === "asleep" || host.session.state === "saving") void host.session.wake();
			else if (m.state === "parked") void m.resume().catch((e) => this.#failed(e));
		};
		this.view.onUse = () => {
			host.session.touched();
			if (!inputWaiting && m.state !== "running") {
				inputWaiting = true;
				wake();
			}
		};
		this.view.addEventListener("refused", () => this.panel.problem(words.otherVersion), { signal });
		this.view.addEventListener("screen", (e) => this.#screen(!!(e as CustomEvent).detail), { signal });
		// A new worker of the kernel: after a give-back of memory, or after sleep.
		m.addEventListener("state", (e) => {
			// Before the desktop is up, run() joins and tells its faults.
			if ((e as CustomEvent<string>).detail === "running") {
				inputWaiting = false;
				return void this.#join().catch((e) => this.#up && this.#failed(e));
			}
			this.#joined = null;
			this.#worker++;
			this.view.pause();
			// The first key can arrive while the worker is still making its park snapshot.
			if (inputWaiting && m.state === "parked") wake();
		}, { signal });
		void guessLayout().then((l) => !signal.aborted && this.panel.layout(l));
	}

	/** One join for each worker, however many ask for it. */
	#join(): Promise<void> {
		return this.#joined ??= (async (worker) => {
			const c = new MessageChannel();
			try {
				await this.#m.ask("desktop", c.port2, [c.port2]);
			} catch (e) {
				if (worker === this.#worker) this.#joined = null;
				throw e;
			}
			// The worker went away meanwhile, or the part ended.
			if (this.#off.signal.aborted || worker !== this.#worker) return c.port1.close();
			this.view.connect(c.port1);
		})(this.#worker);
	}

	/** Start the desktop. A new worker of the machine in the middle of it is no fault: then once more. */
	async run(): Promise<void> {
		for (;;) {
			await this.#running();
			const worker = this.#worker;
			try {
				if (await this.#start()) return;
			} catch (e) {
				if (this.#off.signal.aborted || worker === this.#worker) throw e;
			}
		}
	}

	/** Resolves when the machine runs, and rejects when it is off or the part ends. */
	#running(): Promise<void> {
		const m = this.#m, signal = this.#off.signal;
		return new Promise((done, no) => {
			const off = new AbortController(), look = () => {
				if (m.state === "parked" && !signal.aborted) {
					off.abort();
					void m.resume().then(done, no);
					return;
				}
				if (m.state !== "running" && m.state !== "off" && !signal.aborted) return;
				off.abort();
				if (signal.aborted) no(signal.reason as Error);
				else if (m.state === "off") no(new Error("the machine is off"));
				else done();
			};
			m.addEventListener("state", look, { signal: off.signal });
			signal.addEventListener("abort", look, { signal: off.signal });
			look();
		});
	}

	/** Start the units, or find them running (a machine that came back from its file). False: the picture went away again. */
	async #start(): Promise<boolean> {
		const { view, panel } = this, m = this.#m, signal = this.#off.signal, before = m.stats?.image?.netBytes ?? 0;
		this.#up = false;
		await this.#join();
		signal.throwIfAborted();
		const runs = (await m.exec({ file: SCRIPT, args: ["status"] })).exitCode === 0;
		signal.throwIfAborted();
		if (!runs) {
			panel.steps("screen");
			const count = setInterval(() => signal.aborted ? clearInterval(count) : panel.fetched(Math.round(((m.stats?.image?.netBytes ?? before) - before) / 1e6)), 500);
			try {
				const r = await m.exec({ file: SCRIPT, args: ["start"] });
				if (r.exitCode !== 0) throw new Error(`${SCRIPT} start: exit ${r.exitCode}: ${r.stderr.trim().slice(-300)}`);
			} finally {
				clearInterval(count);
			}
			signal.throwIfAborted();
		}
		await this.#picture();
		if (!runs) {
			panel.steps("windows");
			await quiet(view, QUIET_MS, signal);
			signal.throwIfAborted();
		}
		if (!view.live) return false;
		this.#up = true;
		panel.ready();
		if (!this.#host.box.hidden && !panel.asks) view.box.focus();
		return true;
	}

	/** Resolves when there is a picture. A change of the size later is not a start. */
	#picture(): Promise<void> {
		const { view } = this, signal = this.#off.signal;
		return new Promise((done, no) => {
			if (signal.aborted) return no(signal.reason as Error);
			if (view.live) return done();
			if (view.refused) return no(new Error(words.otherVersion));
			const off = new AbortController(), end = (then: () => void) => () => {
				clearTimeout(timer);
				off.abort();
				then();
			};
			const timer = setTimeout(end(() => no(new Error("the desktop runs, and there is no picture"))), PICTURE_MS);
			view.addEventListener("screen", (e) => (e as CustomEvent).detail && end(done)(), { signal: off.signal });
			view.addEventListener("refused", end(() => no(new Error(words.otherVersion))), { signal: off.signal });
			signal.addEventListener("abort", end(() => no(signal.reason as Error)), { signal: off.signal });
		});
	}

	/** After the start: the X server ended, by a fault or by the menu of the desktop, or it is back. */
	#screen(there: boolean): void {
		if (there || !this.#up) {
			clearTimeout(this.#gone);
			this.#gone = undefined;
			return this.#up ? this.panel.ready() : undefined;
		}
		// A machine that is saved again and again says each time that there is no picture.
		this.#gone ??= setTimeout(() => {
			this.#gone = undefined;
			// While the machine is away the picture says nothing.
			if (this.view.screen) return;
			if (this.#m.state !== "running") return this.#screen(false);
			this.#programs.ended();
			this.panel.problem(words.ended, () => this.#again());
		}, GONE_MS);
	}

	#again(): void {
		void this.run().catch((e) => this.#failed(e));
	}

	#failed(e: Error): void {
		if (this.#off.signal.aborted) return;
		this.#host.session.dispatchEvent?.(new CustomEvent("log", { detail: `desktop: ${e.message}` }));
		this.panel.problem(words.failed, () => this.#again());
	}

	close(): void {
		// A start that fails late must not take the place of the next desktop.
		if (this.#off.signal.aborted) return;
		clearTimeout(this.#gone);
		this.#off.abort(new Error("the desktop was closed"));
		this.surfaces.close();
		this.#programs.end();
		this.panel.close();
		this.view.close();
		this.#host.box.replaceChildren();
	}
}

/** Resolves when nothing was drawn for `ms`, or after 20 seconds. */
async function quiet(view: DesktopView, ms: number, signal: AbortSignal): Promise<void> {
	let last = performance.now();
	const end = last + 20_000, old = view.onDraw;
	view.onDraw = (r, at) => {
		last = at;
		old?.(r, at);
	};
	while (!signal.aborted && performance.now() - last < ms && performance.now() < end) await new Promise((r) => setTimeout(r, 50));
	view.onDraw = old;
}

class Part implements DesktopPart {
	#shown: Shown | null = null;

	get programs(): Surfaces | null {
		return this.#shown?.surfaces ?? null;
	}

	async start(host: DesktopHost): Promise<void> {
		this.stop();
		const m = host.session.machine;
		if (!m) throw new Error("the machine does not run");
		const mine = this.#shown = new Shown(host, m);
		try {
			await mine.run();
		} catch (e) {
			// A start that failed leaves nothing behind. The page says so, and its button starts again.
			mine.close();
			if (this.#shown === mine) this.#shown = null;
			throw e;
		}
	}

	show(visible: boolean): void {
		if (!visible || !this.#shown) return;
		this.#shown.view.resize();
		if (!this.#shown.panel.asks) this.#shown.view.box.focus();
	}

	stop(): void {
		this.#shown?.close();
		this.#shown = null;
	}
}

export default new Part();
