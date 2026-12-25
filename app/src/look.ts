// SPDX-License-Identifier: 0BSD
import { keepEarly, SHARP } from "../../design/src/keep.ts";
import { windows } from "../../design/src/programs.ts";
import type { Stage, StageOptions } from "../../design/src/stage.ts";
import type { MachineRecord } from "./machines.ts";
import { scene, type Life } from "./scene.ts";
import type { View } from "./ui.ts";

const LIFE: Partial<Record<View, Life>> = { steps: "starting", problem: "failed", off: "off", other: "asleep", machine: "awake" };
const SCENE = true;
// A saved Linux is back after about 1.5 s. The scene is only for a start that takes longer, so it never works beside a quick one.
const LATE = 2500;
type Kind = "still" | "scene";
type Mounted = Pick<Stage, "cover" | "hurry" | "away" | "back" | "end">;

export class Look {
	readonly #base: string;
	#stage: Mounted | null = null;
	#kind: Kind | null = null;
	#timer: ReturnType<typeof setTimeout> | undefined;
	#idle: number | undefined;
	#view: View = "wait";
	#visit = 0;

	constructor(base: string) {
		this.#base = base;
		scene.addEventListener("change", () => this.#poster());
	}

	/** The names of the pictures of this site, "debian-desktop": from the page itself. */
	readonly #sets = new Set<string>();

	/** The relief in the page follows the choice of the user, also when no other file of the scene comes. */
	#poster(): string {
		if (typeof document === "undefined") return "";
		const choices = document.querySelector<HTMLTemplateElement>("#scene-preloads"), sheet = document.getElementById("sheet");
		for (const l of choices?.content.querySelectorAll("link") ?? []) this.#sets.add(l.dataset.set!);
		const { system, features } = scene.now, id = system ?? "debian", simple = features.includes("simple-look") && this.#sets.has(`${id}-simple`), desk = `${id}-${simple ? "simple" : "desktop"}`;
		const set = features.includes("desktop") && this.#sets.has(desk) ? desk : `${id}-terminal`;
		if (sheet && system && sheet.dataset.preview !== set) sheet.dataset.preview = set;
		return set;
	}

	/** The user types already: the way into Linux ends now. */
	hurry(): void {
		this.#stage?.hurry();
	}

	view(v: View): void {
		const was = this.#view, life = LIFE[v], visit = ++this.#visit;
		this.#view = v;
		clearTimeout(this.#timer);
		if (this.#idle !== undefined) cancelIdleCallback(this.#idle);
		this.#idle = undefined;
		const interrupted = typeof document !== "undefined" && document.body.hasAttribute("data-cover") && was !== v;
		if (v === "machine" || v === "wait" || interrupted) {
			if (v === "machine") this.#stage?.away();
			else this.#stage?.end();
			this.#stage = this.#kind = null;
		}
		if (life) scene.tell({ life, page: null, step: null });
		if (!SCENE || v === "machine" || v === "wait") return;
		if (v === "steps") {
			this.#stage?.end();
			this.#stage = this.#kind = null;
			this.#timer = setTimeout(() => void this.#come("still", visit, false), LATE);
			return;
		}
		if (this.#kind === "scene") return;
		if (v === "setup") queueMicrotask(() => {
			if (this.#visit === visit) this.#preload();
		});
		this.#idle = requestIdleCallback(() => void this.#come("scene", visit, was === "machine" && v === "off"), { timeout: 1000 });
	}

	#preload(): void {
		// An installation that goes on: the line belongs to Linux, and the scene asks for its colour later.
		if (typeof document === "undefined" || scene.now.life === "making") return;
		const choices = document.querySelector<HTMLTemplateElement>("#scene-preloads");
		if (!choices) return;
		const { features } = scene.now, set = this.#poster();
		const links = Array.from(choices.content.querySelectorAll("link"));
		const theme = document.documentElement.dataset.theme ??
			(matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
		const scale = matchMedia(SHARP).matches ? "2" : "1";
		const available = links.filter(l => l.dataset.set === set && l.dataset.theme === theme && l.dataset.scale === scale);
		if (!available.length) return;
		const ids = new Set(["core", ...windows(features, id => available.some(l => l.dataset.id === id)).map(([id]) => id)]);
		for (const link of available) if (ids.has(link.dataset.id!)) {
			document.head.append(link.cloneNode(true));
			keepEarly(new URL(link.getAttribute("href")!, document.baseURI).href);
		}
		choices.remove();
	}

	machine(r: MachineRecord): void {
		const features = r.setup?.recipe.features ?? r.features ?? (r.name?.endsWith("-desktop") ? ["desktop"] : []);
		scene.tell({ system: r.system, name: r.name ?? null, title: r.title ?? null, features,
			done: r.setup ? Object.keys(r.setup.done) : features });
	}

	async cover(): Promise<void> {
		if (this.#kind === "scene") await this.#stage?.cover().catch(() => {});
	}

	async #come(kind: Kind, visit: number, back: boolean): Promise<void> {
		if (this.#visit !== visit) return;
		try {
			const url = `${this.#base}scene/stage.js`;
			keepEarly(url);
			const { Stage } = await import(url) as { Stage: new (facts: typeof scene, options: StageOptions) => Mounted };
			if (this.#visit !== visit) return;
			this.#stage?.end();
			this.#stage = new Stage(scene, { steps: kind !== "still" });
			this.#kind = kind;
			if (back) await this.#stage.back();
		} catch (e) {
			console.warn("the page has no scene:", e);
		}
	}
}
