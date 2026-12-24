// SPDX-License-Identifier: 0BSD
// Where the setup of a machine is. It is in the record of the machine
// (machines.ts), so a closed tab or a killed browser loses nothing: each
// state can be entered again, and it does only what is missing.
//
//   chosen     the recipe and the plan are written. Nothing is loaded
//   loading    the parts of the system come to the drive, chunk by chunk
//   starting   the disk is made, Linux starts for the first time, and it gets
//              its own identity
//   settings   names, language, keyboard, time zone
//   files      an upgrade only: the files of the user come from the old Linux
//   features   one feature after the other. `done` has those that are in
//   packages   those that a setup file names, one after the other
//   checking   Linux started once more, so that all settings hold, and what the
//              user chose works: a file in the home, the packages, each feature.
//              With nothing installed, and with English, there is no such state:
//              the disk has only the image, which was compared, and the settings
//   commands   the shell lines of a setup file, one after the other
//   saving     Linux is saved so that the next visit goes on from it
//   reopening  the machine was closed, and it opens again as at a next visit.
//              This is the last state in a record: one write then makes the
//              machine ready and takes the setup out of it
//   ready      never written. The machine is there for the user
//
// The recipe is what the user wants. The plan is what it means: the release
// with the SHA-256 of each part is in release.json of the machine from the
// first state on, and `versions` has the packages that the guest chose. So a
// new release of the site changes nothing in a setup that has begun.

import type { Recipe } from "./recipe.ts";

export const STATES = ["chosen", "loading", "starting", "settings", "files", "features", "packages", "checking", "commands", "saving", "reopening", "ready"] as const;
export type State = (typeof STATES)[number];

export interface SetupRecord {
	format: 1;
	recipe: Recipe & { packages?: string[]; commands?: string[] };
	/** An upgrade: the machine whose files come along. It stays as it is. */
	from?: string;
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

export const newSetup = (recipe: SetupRecord["recipe"], quick = false, from?: string): SetupRecord => ({ format: 1, recipe, quick, ...(from ? { from } : {}), state: "chosen", done: {}, left: [], loaded: { done: 0, all: 0 } });
/** Whether Linux starts once more: it installs something, it has the files of an old one, or all its programs get another language. */
export const checks = ({ from, recipe: { features, packages, settings } }: Pick<SetupRecord, "recipe" | "from">): boolean => !!from || features.length > 0 || !!packages?.length || !(settings.language ?? "en").startsWith("en");
/** Whether state `a` comes before `b`. */
export const before = (a: State, b: State): boolean => STATES.indexOf(a) < STATES.indexOf(b);
