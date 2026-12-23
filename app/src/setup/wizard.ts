// SPDX-License-Identifier: 0BSD
// The wizard shows the available choices. Its owner installs a recipe only
// after the user asks. Imported recipes stay in memory until that decision.

import type { Problem } from "../checks.ts";
import type { Release, System } from "../release.ts";
import { scene } from "../scene.ts";
import { closure, costOf, machineName, seconds, without, type Chosen, type Cost, type Here } from "./catalog.ts";
import { h } from "./dom.ts";
import { fileWords, reviewFile } from "./file-review.ts";
import { drawFrame, drawView, pagesOf, plain, type Page } from "./frame.ts";
import { VIEWS } from "./pages.ts";
import { fit, goodName, recommended, type Recipe, type Settings } from "./recipe.ts";
import { FILE_BYTES, parseSetupFile, type FileRecipe } from "./setup-file.ts";
import { text } from "./words.ts";

export interface Pc {
	browser: string;
	os: string;
	memoryGiB: number | null;
	free: number | null;
	another?: boolean;
	net: string;
	here: Here;
	rate: number | null;
	slow: number;
	saver: boolean;
	languages: readonly string[];
	warnings: Problem[];
	settings: Settings;
}

export interface WizardOwner {
	install(x: Recipe, quick: boolean): Promise<void>;
	openSaved(): void;
	/** A copy that a Linux writes into a folder, for example on a USB stick. Not there: this browser cannot open one. */
	openFolder?: () => void;
	remember(x: Recipe | null): void;
}

export class Wizard {
	readonly root: HTMLElement;
	readonly release: Release;
	readonly pc: Pc;
	readonly owner: WizardOwner;
	recipe: Recipe;
	page: Page = "welcome";
	tried = false;
	no: string | { home: string } = "";
	#detour = false;
	#file: FileRecipe | null = null;
	#reading = 0;
	#installing = false;
	#events = new AbortController();

	constructor(root: HTMLElement, release: Release, pc: Pc, owner: WizardOwner, draft: Recipe | null = null) {
		this.root = root;
		this.release = release;
		this.pc = pc;
		this.owner = owner;
		this.recipe = draft ? fit(draft, release) : this.usual;
		const options = { signal: this.#events.signal };
		addEventListener("popstate", this.#onBack, options);
		document.addEventListener("dragover", this.#drag, options);
		document.addEventListener("drop", this.#drag, options);
		root.addEventListener("keydown", (e) => {
			if (!this.#file && e.key === "Enter" && !e.repeat && (e.target as HTMLElement).tagName === "H1") {
				e.preventDefault();
				root.querySelector<HTMLButtonElement>("button.main")?.click();
			}
		}, options);
	}

	get usual(): Recipe {
		return recommended(this.release, this.pc.settings, this.pc.memoryGiB);
	}
	get system(): System {
		return this.release.systems[this.recipe.system]!;
	}
	get name(): string {
		return machineName(this.release, this.recipe);
	}
	get desktop(): boolean {
		return this.recipe.features.includes("desktop");
	}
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
	refuse(why: Wizard["no"]): void {
		this.no = why;
		this.draw();
		document.getElementById("setup-no")?.focus();
	}

	measured(rate: number | null): void {
		this.pc.rate = rate;
		this.tried = true;
		if (this.#file || this.#events.signal.aborted || !["welcome", "summary"].includes(this.page)) return;
		const now = drawView(VIEWS[this.page](this));
		for (const id of ["setup-offer", "setup-time"]) {
			const old = this.root.querySelector(`#${id}`), next = now.querySelector(`#${id}`);
			if (old && next) old.replaceChildren(...next.childNodes);
		}
	}

	feature(id: string, on: boolean): void {
		const all = this.system.features ?? {}, { features } = this.recipe;
		this.set({ features: on ? closure(all, [...features, id]) : without(all, features, id) });
	}

	async #install(x: Recipe, quick: boolean): Promise<void> {
		if (this.#installing) return;
		this.#reading++;
		this.#installing = true;
		try {
			await this.owner.install(x, quick);
		} finally {
			this.#installing = false;
		}
	}

	quick(): void {
		this.recipe = this.usual;
		void this.#install(this.recipe, true);
	}

	next(): void {
		const { name, title } = this.recipe.settings;
		if (this.page === "pc" && !(goodName(name) && goodName(title))) return void this.root.querySelector<HTMLElement>("[aria-invalid=true]")?.focus();
		if (this.page === "summary") return void this.#install(this.#file ?? this.recipe, false);
		const all = this.pages;
		this.go(this.#detour ? "summary" : all[all.indexOf(this.page) + 1]!);
	}
	back(): void {
		history.back();
	}
	change(p: Page): void {
		this.go(p);
		this.#detour = true;
	}

	go(p: Page, keep = false): void {
		this.#reading++;
		if (p !== "summary") this.#file = null;
		if (p === "summary") this.#detour = false;
		this.page = p;
		this.no = "";
		if (!keep) history[history.state?.setup ? "pushState" : "replaceState"]({ setup: p, file: !!this.#file }, "");
		this.draw();
		this.root.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
		this.root.querySelector(".setup-page")?.scrollTo(0, 0);
	}

	readonly #onBack = (e: PopStateEvent) => {
		const state = e.state as { setup?: Page; file?: boolean } | null, p = state?.setup;
		if (p) this.go(this.pages.includes(p) && p !== "progress" && (!state?.file || this.#file) ? p : "welcome", true);
	};

	readonly #drag = (e: DragEvent) => {
		if (document.body.dataset.view !== "setup" || !e.dataTransfer?.types.includes("Files")) return;
		e.preventDefault();
		if (this.page === "welcome" && !this.#installing && e.type === "drop") void this.#read(e.dataTransfer.files);
	};

	async #read(files: FileList): Promise<void> {
		const turn = ++this.#reading;
		try {
			const f = files[0];
			if (files.length !== 1 || !f?.name.toLowerCase().endsWith(".bunix.json")) throw new Error(fileWords.one);
			if (f.size > FILE_BYTES) throw new Error(fileWords.large);
			const bytes = await f.arrayBuffer();
			if (turn !== this.#reading || this.#installing) return;
			const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
			this.#file = parseSetupFile(source, this.release, this.pc.settings, this.pc.memoryGiB);
			this.go("summary");
		} catch (e) {
			if (turn === this.#reading) this.refuse((e as Error).message);
		}
	}

	#tell(): void {
		const x = this.#file ?? this.recipe;
		scene.tell({ system: x.system, name: machineName(this.release, x), title: x.settings.title.trim() || null, features: x.features });
	}

	draw(): void {
		const at = document.activeElement?.id, open = [...this.root.querySelectorAll<HTMLDetailsElement>("details[open]")].map((d) => d.id);
		this.#tell();
		const v = this.#file ? reviewFile(this.release, this.#file, this.pc.memoryGiB, () => this.next(), () => this.back()) : VIEWS[this.page](this);
		if (this.page === "welcome") {
			const input = h("input", { type: "file", accept: ".bunix.json,application/json", hidden: true });
			input.onchange = () => { if (input.files?.length) void this.#read(input.files); };
			v.side = [...v.side ?? [], plain(fileWords.use, () => input.click(), "setup-file"), input];
			v.after = [h("p", { className: "quiet" }, fileWords.help), ...v.after ?? []];
		}
		if (this.no) {
			const why = this.no;
			v.body.push(h("p", { className: "trouble", id: "setup-no", role: "alert", tabindex: -1 },
				typeof why === "string" ? why : [why.home, " ", h("a", { href: "?home" }, text.home.title)]));
		}
		drawFrame(this.root, this.#file ? ["welcome", "summary", "progress"] : this.pages, this.page, v);
		for (const id of open) document.getElementById(id)?.setAttribute("open", "");
		if (at) document.getElementById(at)?.focus({ preventScroll: true });
	}

	close(): void {
		this.#reading++;
		this.#events.abort();
	}
}
