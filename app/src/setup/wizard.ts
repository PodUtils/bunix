// SPDX-License-Identifier: 0BSD
// The wizard: which page is shown, what the user has chosen so far, and the
// ways between the pages. pages.ts draws them. The wizard installs nothing:
// it gives a recipe to its owner (setup.ts).

import type { Problem } from "../checks.ts";
import type { Release, System } from "../release.ts";
import { scene } from "../scene.ts";
import { closure, costOf, machineName, seconds, without, type Chosen, type Cost, type Here } from "./catalog.ts";
import { h } from "./dom.ts";
import { drawFrame, drawView, pagesOf, type Page } from "./frame.ts";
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
	/** This browser has a Linux already, and the user wants one more. */
	another?: boolean;
	/** What does not work, because the page has no relay. Empty: all works. */
	net: string;
	/** How much of the release is in this browser already. */
	here: Here;
	/** Bytes a second of the line; null until it is measured, and when that did not work. */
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
	/** The user has decided. If it cannot begin, the owner calls refuse(). */
	install(x: Recipe, quick: boolean): Promise<void>;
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
	/** The line was measured, or that did not work. */
	tried = false;
	/** Why the installation cannot begin. */
	no = "";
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
			// Right after a new page the focus is on its title, and Enter goes on from there. In a control Enter belongs to the control.
			if (e.key === "Enter" && !e.repeat && (e.target as HTMLElement).tagName === "H1") {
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
	/** Setup can change the name, the language and the time zone of this Linux. */
	get sets(): boolean {
		return "settings" in this.system.agent.limits;
	}

	get pages(): Page[] {
		return pagesOf(this.release, this.recipe.system);
	}

	cost(x: Chosen = this.recipe): Cost {
		return costOf(this.release, x, this.pc.here);
	}
	seconds(x: Chosen = this.recipe): number | null {
		return seconds(this.cost(x), this.pc.rate, this.pc.slow);
	}

	set(change: Partial<Recipe>): void {
		this.recipe = fit({ ...this.recipe, ...change }, this.release);
		this.owner.remember(this.recipe);
		this.#tell();
	}
	setting(change: Partial<Settings>): void {
		this.set({ settings: { ...this.recipe.settings, ...change } });
	}
	/** The installation cannot begin, and this is why. The user can change the choice. */
	refuse(why: string): void {
		this.no = why;
		this.draw();
		document.getElementById("setup-no")?.focus();
	}
	/** The line was measured, or not: only the words about time change, and nothing else moves. */
	measured(rate: number | null): void {
		this.pc.rate = rate;
		this.tried = true;
		const now = drawView(VIEWS[this.page](this));
		for (const id of ["setup-offer", "setup-time"]) {
			const old = this.root.querySelector(`#${id}`), next = now.querySelector(`#${id}`);
			if (old && next) old.replaceChildren(...next.childNodes);
		}
	}
	/** Turn a feature on, with what it needs, or off, with what needs it. */
	feature(id: string, on: boolean): void {
		const all = this.system.features ?? {}, { features } = this.recipe;
		this.set({ features: on ? closure(all, [...features, id]) : without(all, features, id) });
	}

	/** The recommended way: from the first page straight to the installation. */
	quick(): void {
		this.recipe = this.usual;
		void this.owner.install(this.recipe, true);
	}

	/** A page can go on only when its answers are good. */
	get #good(): boolean {
		const { name, title } = this.recipe.settings;
		return this.page !== "pc" || goodName(name) && goodName(title);
	}

	next(): void {
		if (!this.#good) return void this.root.querySelector<HTMLElement>("[aria-invalid=true]")?.focus();
		if (this.page === "summary") return void this.owner.install(this.recipe, false);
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
		this.no = "";
		if (!keep) history[history.state?.setup ? "pushState" : "replaceState"]({ setup: p }, "");
		this.draw();
		const title = this.root.querySelector<HTMLElement>("h1");
		// A screen reader then reads the new page from its title on.
		title?.focus({ preventScroll: true });
		this.root.querySelector(".setup-page")?.scrollTo(0, 0);
	}

	readonly #onBack = (e: PopStateEvent) => {
		const p = (e.state as { setup?: Page } | null)?.setup;
		// A page that this choice does not have any more: the first one is always there.
		if (p) this.go(this.pages.includes(p) && p !== "progress" ? p : "welcome", true);
	};

	/** The look of the page follows each choice. */
	#tell(): void {
		const { system, features, settings } = this.recipe;
		scene.tell({ system, name: this.name, title: settings.title.trim() || null, features });
	}

	/** Draw the page again, for example when the line was measured. What has the focus keeps it. */
	draw(): void {
		const at = document.activeElement?.id, open = [...this.root.querySelectorAll<HTMLDetailsElement>("details[open]")].map((d) => d.id);
		this.#tell();
		const v = VIEWS[this.page](this);
		drawFrame(this.root, this.pages, this.page, this.no ? { ...v, body: [...v.body, h("p", { className: "trouble", id: "setup-no", role: "alert", tabindex: -1 }, this.no)] } : v);
		for (const id of open) (document.getElementById(id) as HTMLDetailsElement | null)?.setAttribute("open", "");
		if (at) document.getElementById(at)?.focus({ preventScroll: true });
	}

	close(): void {
		removeEventListener("popstate", this.#onBack);

	}
}
