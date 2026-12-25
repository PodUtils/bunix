// SPDX-License-Identifier: 0BSD
// The wizard: which page is shown, what the user has chosen so far, and the
// ways between the pages. pages.ts draws them. The wizard installs nothing:
// it gives a recipe to its owner (setup.ts).
// A recipe from a file stays in memory until the user decides.

import type { Problem } from "../checks.ts";
import type { Release, System } from "../release.ts";
import { scene } from "../scene.ts";
import { costOf, machineName, seconds, type Chosen, type Cost, type Here } from "./catalog.ts";
import { choose } from "./choices.ts";
import type { Look } from "./choose.ts";
import { h } from "./dom.ts";
import { fileWords, reviewFile } from "./file-review.ts";
import { drawFrame, drawView, pagesOf, plain, type Page } from "./frame.ts";
import { VIEWS } from "./pages.ts";
import { fit, goodName, recommended, type Recipe, type Settings } from "./recipe.ts";
import { FILE_BYTES, parseSetupFile, type FileRecipe } from "./setup-file.ts";
import { text } from "./words.ts";

/** What the page knows about this PC. */
export interface Pc {
	browser: string;
	/** For the sentence about the files of this PC; "" if nobody knows. */
	os: string;
	/** As the browser says it: never more than a limit of its own. */
	memoryGiB: number | null;
	/** Bytes that this site can still store. */
	free: number | null;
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
	/** A copy that a Linux writes into a folder, for example on a USB stick. Not there: this browser cannot open one. */
	openFolder?: () => void;
	/** The user brings a Linux. Null: the release cannot do it. */
	own: (() => void) | null;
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
	no: string | { home: string } = "";
	/** How the page of the programs looks now. */
	readonly look: Look = { everything: false, find: "" };
	/** The user came from the summary to change one thing, and goes back there. */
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

	/** What a new user of this PC gets with one click. */
	get usual(): Recipe {
		return recommended(this.release, this.pc.settings, this.pc.memoryGiB);
	}
	/** The same without a desktop, for a slow line. Null: the usual one has none. */
	get light(): Recipe | null {
		const x = this.usual, features = choose(this.release.systems[x.system]!.features ?? {}, x.features, "desktop", false);
		return x.features.includes("desktop") ? { ...x, features } : null;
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
	refuse(why: Wizard["no"]): void {
		this.no = why;
		this.draw();
		document.getElementById("setup-no")?.focus();
	}

	/** The line was measured, or not: only the words about time change, and nothing else moves. */
	measured(rate: number | null): void {
		this.pc.rate = rate;
		this.tried = true;
		if (this.#file || this.#events.signal.aborted || !["welcome", "summary"].includes(this.page)) return;
		const v = VIEWS[this.page](this), now = h("div", {}, drawView(v), v.side ?? []);
		for (const id of ["setup-offer", "setup-text", "setup-time"]) {
			const old = this.root.querySelector(`#${id}`), next = now.querySelector(`#${id}`);
			if (old && next) old.replaceChildren(...next.childNodes);
		}
	}

	/** Turn a feature on, with what it needs, or off, with what needs it. */
	feature(id: string, on: boolean): void {
		this.set({ features: choose(this.system.features ?? {}, this.recipe.features, id, on) });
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

	/** The recommended way, or the light one: from the first page straight to the installation. */
	quick(x: Recipe = this.usual): void {
		this.recipe = x;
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
	/** From the summary to one page and back. */
	change(p: Page): void {
		this.go(p);
		this.#detour = true;
	}

	/** From the page with everything to one field of the settings. */
	field(id: string): void {
		this.go("pc");
		const field = document.getElementById(id);
		field?.closest("details")?.setAttribute("open", "");
		field?.focus();
	}

	/** Show a page. `keep`: the browser went there itself. */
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

	/** The look of the page follows each choice. */
	#tell(): void {
		const x = this.#file ?? this.recipe;
		scene.tell({ system: x.system, name: machineName(this.release, x), title: x.settings.title.trim() || null, features: x.features });
	}

	/** Draw the page again, for example when the line was measured. What has the focus keeps it. */
	draw(): void {
		const at = document.activeElement?.id, open = [...this.root.querySelectorAll<HTMLDetailsElement>("details[open]")].map((d) => d.id);
		this.#tell();
		const v = this.#file ? reviewFile(this.release, this.#file, this.pc.memoryGiB, () => this.next(), () => this.back()) : VIEWS[this.page](this);
		if (this.page === "welcome") {
			const input = h("input", { type: "file", accept: ".bunix.json,application/json", hidden: true });
			input.onchange = () => { if (input.files?.length) void this.#read(input.files); };
			if (this.owner.own) v.side = [...v.side ?? [], plain(text.own.use, this.owner.own, "setup-bring")];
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
