// SPDX-License-Identifier: 0BSD
// The one place where the page says how the machine is. The look of the page
// (its scene, its style sheet) listens here and asks nobody else. It has
// facts only: no text, no colour, no size. The same facts are attributes of
// the body (data-scene-...), so a style sheet alone can use them.

export type Life = "none" | "making" | "starting" | "awake" | "saving" | "asleep" | "off" | "failed";

export interface SceneState {
	/** The page of setup, or null outside of setup. */
	page: string | null;
	/** The state of a setup that works (setup/state.ts), or null. */
	step: string | null;
	/** The id of the system, for example "debian", and its name, bunix-debian-13.8-desktop. */
	system: string | null;
	name: string | null;
	/** The name that the user gave to it, or null. */
	title: string | null;
	/** The ids of the features that the user picked, and of those that are in. */
	features: string[];
	done: string[];
	/** How much of the whole work is done, 0 to 1. */
	part: number;
	/** The parts of the system by their role in the release (kernel, image, layer ...), each from 0 to 1 while it arrives, and their bytes. */
	parts: Record<string, number>;
	share: Record<string, number>;
	/** Setup waits: "offline", "full", or another code. Null: nothing is wrong. */
	trouble: string | null;
	life: Life;
}

const EMPTY: SceneState = { page: null, step: null, system: null, name: null, title: null, features: [], done: [], part: 0, parts: {}, share: {}, trouble: null, life: "none" };

/** Event "change": something in `now` is new. */
export class Scene extends EventTarget {
	now: SceneState = EMPTY;

	tell(x: Partial<SceneState>): void {
		const old = this.now, now = { ...old, ...x };
		if (JSON.stringify(old) === JSON.stringify(now)) return;
		this.now = now;
		if (typeof document !== "undefined") for (const k of ["page", "step", "system", "trouble", "life"] as const) {
			if (now[k] === null) delete document.body.dataset[`scene${k[0]!.toUpperCase()}${k.slice(1)}`];
			else document.body.dataset[`scene${k[0]!.toUpperCase()}${k.slice(1)}`] = now[k];
		}
		this.dispatchEvent(new Event("change"));
	}
}
export const scene = new Scene();
