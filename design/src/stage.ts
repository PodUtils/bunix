// SPDX-License-Identifier: 0BSD
import type { Scene } from "../../app/src/scene.ts";
import { composition } from "./composition.ts";
import { mount } from "./scene.ts";
import { isDark, isStill, onTheme } from "./theme.ts";

export interface StageOptions {
	steps?: boolean;
}

export class Stage {
	readonly #facts: Scene;
	readonly #off: () => void;
	readonly #changes: MutationObserver;
	#mounted: ReturnType<typeof mount> = null;

	constructor(facts: Scene, options: StageOptions = {}) {
		this.#facts = facts;
		const sheet = document.getElementById("sheet");
		if (sheet) this.#mounted = mount(sheet, {
			base: new URL("./", import.meta.url).href,
			get reduced() { return options.steps === false || isStill(); }
		});
		facts.addEventListener("change", this.#tell);
		this.#off = onTheme(this.#tell);
		this.#changes = new MutationObserver(this.#tell);
		this.#changes.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-motion"] });
		this.#tell();
	}

	#tell = (): void => {
		this.#mounted?.set(composition(this.#facts.now, isDark() ? "dark" : "light"));
	};

	async cover(): Promise<void> {
		if (!this.#mounted) return;
		document.body.dataset.cover = "in";
		await this.#mounted.enter();
	}

	hurry(): void {
		this.#mounted?.hurry();
	}

	away(): void {
		this.end();
	}

	async back(): Promise<void> {
		if (!this.#mounted) return;
		document.body.dataset.cover = "down";
		await this.#mounted.leave();
		if (this.#mounted) delete document.body.dataset.cover;
	}

	end(): void {
		this.#facts.removeEventListener("change", this.#tell);
		this.#changes.disconnect();
		this.#off();
		this.#mounted?.dispose();
		this.#mounted = null;
		delete document.body.dataset.cover;
	}
}
