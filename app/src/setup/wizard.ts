// SPDX-License-Identifier: 0BSD
// The wizard: which page is shown, what the user has chosen so far, and the
// ways between the pages. pages.ts draws them. The wizard installs nothing:
// it gives a recipe to its owner (setup.ts).

import type { Problem } from "../checks.ts";
import type { Release, System } from "../release.ts";
import { scene } from "../scene.ts";
import { closure, costOf, machineName, seconds, without, type Cost } from "./catalog.ts";
import { drawFrame, pagesOf, type Page } from "./frame.ts";
import { VIEWS } from "./pages.ts";
import { fit, goodName, recommended, type Recipe, type Settings } from "./recipe.ts";

/** What the page knows about this PC. */
export interface Pc {
	browser: string;
	/** For the sentence about the files of this PC; "" if nobody knows. */
	os: string;
	/** As the browser says it: never more than a limit of its own. */
	memoryGiB: number | null;
	/** Bytes that this site can still store. */
	free: number | null;
	/** Bytes a second of the line; null until it is measured. */
	rate: number | null;
	/** How much slower than the PC of the build. */
	slow: number;
	/** The user asked the browser to save data. */
	saver: boolean;
	languages: readonly string[];
	/** Problems that do not stop Linux. */
	warnings: Problem[];
	settings: Settings;
}

export interface WizardOwner {
	/** The user has decided. */
	install(x: Recipe, quick: boolean): void;
	openSaved(): void;
	/** The choices so far, for a page that is loaded again. */
	remember(x: Recipe | null): void;
}

export class Wizard {
	readonly root: HTMLElement;
	readonly release: Release;
	readonly pc: Pc;
	readonly owner: WizardOwner;
	recipe: Recipe;
	page: Page = "welcome";
	/** The user came from the summary to change one thing, and goes back there. */
	#detour = false;

	constructor(root: HTMLElement, release: Release, pc: Pc, owner: WizardOwner, draft: Recipe | null = null) {
		this.root = root;
		this.release = release;
		this.pc = pc;
		this.owner = owner;
		this.recipe = draft ? fit(draft, release) : this.usual;
		addEventListener("popstate", this.#onBack);
		root.onkeydown = (e) => {
			// Enter goes on from anywhere but a control that uses it itself.
			if (e.key === "Enter" && !(e.target as HTMLElement).closest("button, a, select, summary, textarea")) {
				e.preventDefault();
				root.querySelector<HTMLButtonElement>("button.main")?.click();
			}
		};
	}

	/** What a new user of this PC gets with one click. */
	get usual(): Recipe {
		return recommended(this.release, this.pc.settings, this.pc.memoryGiB);
	}
	get system(): System {
		return this.release.systems[this.recipe.system]!;
	}
	/** bunix-debian-13.8-desktop */
	get name(): string {
		return machineName(this.release, this.recipe);
	}
	get desktop(): boolean {
		return this.recipe.features.includes("desktop");
	}

	get pages(): Page[] {
		return pagesOf(this.release, this.recipe.system);
	}

	cost(x: Pick<Recipe, "system" | "features"> = this.recipe): Cost {
		return costOf(this.release, x);
	}
	seconds(x: Pick<Recipe, "system" | "features"> = this.recipe): number | null {
		return seconds(this.cost(x), this.pc.rate, this.pc.slow);
	}

	set(change: Partial<Recipe>): void {
		this.recipe = fit({ ...this.recipe, ...change }, this.release);
		this.owner.remember(this.recipe);
	}
	setting(change: Partial<Settings>): void {
		this.set({ settings: { ...this.recipe.settings, ...change } });
	}
	/** Turn a feature on, with what it needs, or off, with what needs it. */
	feature(id: string, on: boolean): void {
		const all = this.system.features ?? {}, { features } = this.recipe;
		this.set({ features: on ? closure(all, [...features, id]) : without(all, features, id) });
	}

	/** The recommended way: from the first page straight to the installation. */
	quick(): void {
		this.recipe = this.usual;
		this.owner.install(this.recipe, true);
	}

	/** A page can go on only when its answers are good. */
	get #good(): boolean {
		const { name, title } = this.recipe.settings;
		return this.page !== "pc" || goodName(name) && goodName(title);
	}

	next(): void {
		if (!this.#good) return void this.root.querySelector<HTMLElement>("[aria-invalid=true]")?.focus();
		if (this.page === "summary") return this.owner.install(this.recipe, false);
		const all = this.pages;
		this.go(this.#detour ? "summary" : all[all.indexOf(this.page) + 1]!);
	}
	back(): void {
		history.back();
	}
	/** From the summary to one page and back. */
	change(p: Page): void {
		this.go(p);
		this.#detour = true;
	}

	/** Show a page. `keep`: the browser went there itself. */
	go(p: Page, keep = false): void {
		if (p === "summary") this.#detour = false;
		this.page = p;
		if (!keep) history[history.state?.setup ? "pushState" : "replaceState"]({ setup: p }, "");
		this.draw();
		const title = this.root.querySelector<HTMLElement>("h1");
		// A screen reader then reads the new page from its title on.
		title?.focus({ preventScroll: true });
		this.root.querySelector(".setup-page")?.scrollTo(0, 0);
	}

	readonly #onBack = (e: PopStateEvent) => {
		const p = (e.state as { setup?: Page } | null)?.setup;
		if (p && this.pages.includes(p) && p !== "progress" && this.page !== "progress") this.go(p, true);
	};

	/** Draw the page again, for example when the line was measured. What has the focus keeps it. */
	draw(): void {
		const at = document.activeElement?.id, open = [...this.root.querySelectorAll<HTMLDetailsElement>("details[open]")].map((d) => d.id);
		scene.tell({ system: this.recipe.system, name: this.name, features: this.recipe.features });
		drawFrame(this.root, this.pages, this.page, VIEWS[this.page](this));
		for (const id of open) (document.getElementById(id) as HTMLDetailsElement | null)?.setAttribute("open", "");
		if (at) document.getElementById(at)?.focus({ preventScroll: true });
	}

	close(): void {
		removeEventListener("popstate", this.#onBack);

	}
}
