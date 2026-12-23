// SPDX-License-Identifier: 0BSD
// The cloth on the page of bunix. It listens to the facts of the page
// (app/src/scene.ts) and asks nobody else. The page loads this file when the
// browser has nothing else to do, and works without it: then the still
// picture stays. Linux never waits for the cloth.

import type { Scene, SceneState } from "../../app/src/scene.ts";
import { clothOf, type Cloth, type PartId } from "./draft.ts";
import { ClothScene, type Look, type Options } from "./scene/scene.ts";
import { isDark, isStill, onTheme } from "./theme.ts";

/** The parts of a release (Role in app/src/release.ts) as parts of the cloth. */
const PARTS: Record<string, PartId> = { kernel: "kernel", runtime: "kernel", image: "base", golden: "base", desktop: "desktop", layer: "programs", pack: "programs" };

export function lookOf(s: SceneState, cloth: Cloth): Look {
	const at = PARTS[Object.entries(s.parts).find(([, p]) => p < 1)?.[0] ?? ""] ?? "base", look = (pose: Look["pose"], part = 1): Look => ({ cloth, pose, part, at });
	if (s.life === "failed" || s.life === "making" && s.trouble) return look("fault");
	if (s.life === "making") return s.part >= 1 ? look("awake") : look("making", s.part);
	return look(s.life === "none" ? "preview" : s.life === "asleep" || s.life === "saving" || s.life === "off" ? "asleep" : "awake");
}

export class Stage {
	readonly facts: Scene;
	#scene: ClothScene | null = null;
	#key = "";
	#cloth: Cloth = clothOf();
	#off = onTheme(() => this.theme());
	#o: Options;

	constructor(facts: Scene, o: Options = {}) {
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
		if (this.#scene) return;
		const canvas = document.getElementById("cloth") as HTMLCanvasElement;
		this.#scene = ClothScene.open(canvas, { place: document.getElementById("place"), dark: isDark(), still: isStill(), ...this.#o });
		canvas.addEventListener("lost", () => { this.#drop(); });
		this.#facts();
	}

	/** The cloth comes down over the page. It is there when the promise ends. Then show Linux, and call away(). */
	async cover(): Promise<void> {
		if (!this.#scene) return;
		document.body.dataset.cover = "down";
		await this.#scene.enter();
	}
	/** Linux has the window: the cloth goes, and with it all memory and the WebGL context. */
	away(): void {
		if (!this.#scene) return;
		document.body.dataset.cover = "away";
		setTimeout(() => { if (document.body.dataset.cover === "away") this.#drop(); }, isStill() ? 0 : 320);
	}
	/** Linux goes to sleep: the cloth lies over the window and is rolled up. */
	async back(): Promise<void> {
		this.#drop();
		this.open();
		const s = this.#scene as ClothScene | null;
		if (!s) return;
		document.body.dataset.cover = "down";
		s.cover();
		await s.leave();
		delete document.body.dataset.cover;
	}

	theme(): void {
		this.#scene?.change({ dark: isDark(), still: isStill() });
	}

	#drop(): void {
		this.#scene?.end();
		this.#scene = null;
		delete document.body.dataset.cover;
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
		if (!document.body.dataset.cover) this.#scene?.set(lookOf(s, this.#cloth));
	};

	end(): void {
		this.#off();
		this.facts.removeEventListener("change", this.#facts);
		this.#drop();
	}
}
