// SPDX-License-Identifier: 0BSD
// The cloth on the page of bunix. It listens to the facts of the page
// (app/src/scene.ts) and asks nobody else. The page loads this file when the
// browser has nothing else to do, and works without it: then the still
// picture stays. Linux never waits for the cloth.

import type { Scene, SceneState } from "../../app/src/scene.ts";
import { clothOf, type Cloth, type PartId } from "./draft.ts";
import type { Look } from "./scene/look.ts";
import { ClothScene, type Options } from "./scene/scene.ts";
import { drawAbove, drawStill, restOf } from "./still.ts";
import { isDark, isStill, onTheme } from "./theme.ts";

/** Without a graphics card a way from one pose to another is this many pictures, one each so many ms: about 50 ms of the CPU for each. */
const PICTURES = 7, EACH = 130;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The parts of a release (Role in app/src/release.ts) as parts of the cloth. */
const PARTS: Record<string, PartId> = { kernel: "kernel", runtime: "kernel", image: "base", golden: "base", desktop: "desktop", layer: "programs", pack: "programs" };

export function lookOf(s: SceneState, cloth: Cloth): Look {
	const at = PARTS[Object.entries(s.parts).find(([, p]) => p < 1)?.[0] ?? ""] ?? "base", look = (pose: Look["pose"], part = 1): Look => ({ cloth, pose, part, at });
	if (s.life === "failed" || s.life === "making" && s.trouble) return look("fault");
	// Only a whole row changes the picture.
	if (s.life === "making") return s.part >= 1 ? look("awake") : look("making", Math.floor(s.part * cloth.picks) / cloth.picks);
	return look(s.life === "none" ? "preview" : s.life === "asleep" || s.life === "saving" || s.life === "off" ? "asleep" : "awake");
}

export interface StageOptions extends Options {
	/** Draw it as in a browser without WebGL. */
	flat?: boolean;
	/** False: without WebGL there is only the end of a way, for the time when Linux needs the CPU. */
	steps?: boolean;
}

export class Stage {
	readonly facts: Scene;
	#scene: ClothScene | null = null;
	#key = "";
	#cloth: Cloth = clothOf();
	#off = onTheme(() => this.theme());
	#o: StageOptions;
	/** Without WebGL: the still picture is drawn again when the window changes. */
	#size: ResizeObserver | null = null;
	/** What the still picture shows. */
	#drawn = "";
	#out = 0;
	#step: ReturnType<typeof setTimeout> | undefined;

	constructor(facts: Scene, o: StageOptions = {}) {
		this.facts = facts;
		this.#o = o;
		facts.addEventListener("change", this.#facts);
		this.open();
	}

	/** How many pictures were drawn. */
	get frames(): number {
		return this.#scene?.frames ?? 0;
	}
	get running(): boolean {
		return !!this.#scene;
	}

	/** Show the cloth. After away() this needs a new canvas, because the old one has given its context back. */
	open(): void {
		if (this.#scene || this.#size) return;
		const canvas = document.getElementById("cloth") as HTMLCanvasElement;
		this.#scene = this.#o.flat ? null : ClothScene.open(canvas, { place: document.getElementById("place"), dark: isDark(), still: isStill(), ...this.#o });
		if (!this.#scene) return this.#flat();
		canvas.addEventListener("lost", () => { this.#drop(); this.#flat(); });
		this.#facts();
	}

	/** This browser gives no WebGL2, or took it away: a still picture. */
	#flat(): void {
		// A canvas that had a WebGL context has no other one.
		this.#fresh();
		this.#size = new ResizeObserver(() => this.#still(true));
		this.#size.observe(document.getElementById("sheet")!);
		this.#size.observe(document.getElementById("place")!);
		this.#facts();
	}
	#still(again = false): void {
		const canvas = document.getElementById("cloth") as HTMLCanvasElement, look = lookOf(this.facts.now, this.#cloth), key = `${this.#key} ${look.pose} ${look.part} ${look.at}`;
		if (key === this.#drawn && !again) return;
		const from = this.#out, to = restOf(look), moves = !again && !!this.#drawn && Math.abs(to - from) > .5 && !isStill() && this.#o.steps !== false;
		this.#drawn = key;
		clearTimeout(this.#step);
		const draw = (out: number) => {
			this.#out = out;
			drawStill(canvas, look, canvas.getBoundingClientRect(), document.getElementById("place")!.getBoundingClientRect(), isDark(), out);
			canvas.dataset.drawn = "";
		};
		if (!moves) return draw(to);
		const step = (n: number) => { const t = n / PICTURES; draw(from + (to - from) * t * t * (3 - 2 * t)); if (n < PICTURES) this.#step = setTimeout(() => step(n + 1), EACH); };
		step(1);
	}

	/** The cloth comes down over the page. It is there when the promise ends. Then show Linux, and call away(). */
	async cover(): Promise<void> {
		if (this.#size) return this.#above();
		if (!this.#scene) return;
		document.body.dataset.cover = "down";
		await this.#scene.enter();
	}
	/** The same without WebGL: the picture on the page goes over into one of the whole window. */
	async #above(): Promise<void> {
		const canvas = document.getElementById("cloth") as HTMLCanvasElement;
		clearTimeout(this.#step);
		this.#size!.disconnect();
		canvas.style.opacity = "0";
		await pause(isStill() ? 0 : 300);
		document.body.dataset.cover = "down";
		drawAbove(canvas, lookOf(this.facts.now, this.#cloth), innerWidth, innerHeight, isDark());
		canvas.style.opacity = "";
		await pause(isStill() ? 0 : 500);
	}
	/** Linux has the window: the cloth goes, and with it all memory and the WebGL context. */
	away(): void {
		if (!this.#scene && !document.body.dataset.cover) return this.#drop();
		document.body.dataset.cover = "away";
		setTimeout(() => { if (document.body.dataset.cover === "away") this.#drop(); }, isStill() ? 0 : 320);
	}
	/** Linux goes to sleep: the cloth lies over the window and is rolled up. */
	async back(): Promise<void> {
		this.#drop();
		this.open();
		const s = this.#scene;
		if (!s) return;
		document.body.dataset.cover = "down";
		s.cover();
		await s.leave();
		delete document.body.dataset.cover;
	}

	theme(): void {
		this.#scene?.change({ dark: isDark(), still: isStill() });
		if (this.#size) this.#still(true);
	}

	#drop(): void {
		this.#scene?.end();
		this.#scene = null;
		clearTimeout(this.#step);
		this.#drawn = "";
		this.#size?.disconnect();
		this.#size = null;
		delete document.body.dataset.cover;
		this.#fresh();
	}
	#fresh(): void {
		const old = document.getElementById("cloth")!, fresh = old.cloneNode(false) as HTMLCanvasElement;
		delete fresh.dataset.drawn;
		fresh.width = fresh.height = 1;
		old.replaceWith(fresh);
	}

	readonly #facts = (): void => {
		const s = this.facts.now, key = JSON.stringify([s.system, s.features, s.title]);
		// The same machine keeps the same object: the scene sees by it that nothing has changed.
		if (key !== this.#key) this.#cloth = clothOf({ system: s.system ?? "debian", desktop: !s.system || s.features.includes("desktop"), features: s.features, name: s.title ?? "" });
		this.#key = key;
		if (this.#size && !document.body.dataset.cover) return this.#still();
		if (!document.body.dataset.cover) this.#scene?.set(lookOf(s, this.#cloth));
	};

	end(): void {
		this.#off();
		this.facts.removeEventListener("change", this.#facts);
		this.#drop();
	}
}
