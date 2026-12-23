// SPDX-License-Identifier: 0BSD
// Between the page and its look (design/). The cloth of the machine is not
// needed for anything: it comes when the browser has nothing else to do, it
// never delays Linux, and nothing of it stays while Linux has the window.

import { barHem, tabIcon } from "../../design/src/samples.ts";
import type { Stage, StageOptions } from "../../design/src/stage.ts";
import type { MachineRecord } from "./machines.ts";
import { scene, type Life } from "./scene.ts";
import type { View } from "./ui.ts";

const LIFE: Partial<Record<View, Life>> = { steps: "starting", problem: "failed", off: "off", other: "asleep", machine: "awake" };
/** A saved machine is there after 1 to 2 s, and then nobody misses the cloth. A start that takes longer gets a still picture. */
const LATE = 700;
type Kind = "scene" | "still";

export class Look {
	readonly #base: string;
	#stage: Stage | null = null;
	#kind: Kind | null = null;
	#timer: ReturnType<typeof setTimeout> | undefined;
	#was: View = "wait";

	constructor(base: string) {
		this.#base = base;
	}

	/** The page shows another view. */
	view(v: View): void {
		const was = this.#was, life = LIFE[v];
		this.#was = v;
		clearTimeout(this.#timer);
		if (life) scene.tell({ life, page: null, step: null });
		if (v === "machine") {
			this.#stage?.away();
			this.#kind = null;
			this.#threads();
		} else if (v === "steps") this.#timer = setTimeout(() => void this.#come("still"), LATE);
		else if (v !== "wait") requestIdleCallback(() => void this.#come("scene", was === "machine" && v === "off"), { timeout: 1000 });
	}

	/** The facts of the machine that the page has now. */
	machine(r: MachineRecord): void {
		// The full name of a machine says if it has a desktop.
		scene.tell({ system: r.system, name: r.name ?? null, title: r.title ?? null, features: r.features ?? (r.name?.endsWith("-desktop") ? ["desktop"] : []) });
	}

	/** The user opens Linux for the first time: the cloth comes down over the window. It ends in any case. */
	async cover(): Promise<void> {
		if (this.#kind === "scene") await this.#stage?.cover().catch(() => {});
	}

	/** `back`: the cloth lies over the window, and is rolled up. */
	async #come(kind: Kind, back = false): Promise<void> {
		// While the file came, the page can have gone on.
		const wanted = () => (this.#was === "steps" ? "still" : this.#was === "machine" ? null : "scene") === kind;
		if (!wanted() || this.#kind === kind) return;
		try {
			const { Stage } = await import(`${this.#base}stage.js`) as { Stage: new (facts: typeof scene, o: StageOptions) => Stage };
			if (!wanted() || this.#kind === kind) return;
			this.#stage?.end();
			this.#stage = new Stage(scene, { flat: kind === "still", steps: kind !== "still" });
			this.#kind = kind;
			if (back) await this.#stage.back();
		} catch (e) {
			console.warn("the page has no cloth:", e);
		}
	}

	/** The threads of this machine above the bar, and as the icon of the tab. */
	#threads(): void {
		const { system, features, title } = scene.now;
		if (!system) return;
		const x = { system, features, desktop: features.includes("desktop"), name: title ?? "" };
		document.documentElement.style.setProperty("--hem", barHem(x));
		document.querySelector<HTMLLinkElement>("link[rel=icon]")?.setAttribute("href", tabIcon(x));
	}
}
