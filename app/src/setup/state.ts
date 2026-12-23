// SPDX-License-Identifier: 0BSD
// Setup writes the next state only after the current work ends. The last
// write makes the machine ready and removes the setup at the same time.

import type { Recipe } from "./recipe.ts";

export const STATES = ["chosen", "loading", "starting", "settings", "features", "packages", "checking", "commands", "saving", "reopening", "ready"] as const;
export type State = (typeof STATES)[number];

export interface SetupRecord {
	format: 1;
	recipe: Recipe & { packages?: string[]; commands?: string[] };
	/** The user took the recommended setup: the pages between were never shown. */
	quick?: boolean;
	state: State;
	/** The features that the guest has reported as installed, with the versions of their packages. */
	done: Record<string, string[]>;
	/** The user chose to continue without these features. */
	left: string[];
	/** The features that are installed, and whose test failed. */
	failed?: string[];
	/** Positions in the recipe. Two identical shell lines are separate orders. */
	nextPackage?: number;
	nextCommand?: number;
	/** Bytes that are here, and all bytes, when the page wrote this last. */
	loaded: { done: number; all: number };
}

export const newSetup = (recipe: SetupRecord["recipe"], quick = false): SetupRecord => ({ format: 1, recipe, quick, state: "chosen", done: {}, left: [], loaded: { done: 0, all: 0 } });
/** Whether state `a` comes before `b`. */
export const before = (a: State, b: State): boolean => STATES.indexOf(a) < STATES.indexOf(b);
