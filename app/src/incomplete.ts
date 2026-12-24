// SPDX-License-Identifier: 0BSD
// Files of a program are missing, and they do not come (without.ts). The user
// decides before Linux starts: try again, or start without all programs of
// setup. Then only the home folder is saved, and the page says so all the time.

import { CodedError } from "../../mem/src/codes.ts";
import { text } from "./setup/words.ts";
import type { Digest } from "./release.ts";
import type { Session } from "./session.ts";
import { ask, dialog, el } from "./ui.ts";
import { ownersOf } from "./without.ts";
import { size } from "./words.ts";

export interface LayerNews {
	digest: Digest;
	done: number;
	all: number;
}
/** What the page does before it asks. */
export const fetching = ({ digest, done, all }: LayerNews, { release, system }: Pick<Session, "release" | "system">): string =>
	text.incomplete.fetching(ownersOf(release, system, digest), size(done), size(all));

let drop: ((why: Error) => void) | null = null;

/** The files of `missing` do not come. True: start without `all`. False: try again. It rejects when the machine goes to another tab. */
export function askWithout(missing: string[], all: string[]): Promise<boolean> {
	const t = text.incomplete, d = dialog("d-without");
	el("without-title").textContent = t.title(missing);
	el("without-text").textContent = t.text(all);
	el("without-again").textContent = t.again;
	el("without-start").textContent = t.start;
	// Escape is no answer: one of the two loses something.
	d.oncancel = (e) => e.preventDefault();
	return new Promise<boolean>((resolve, reject) => {
		el("without-again").onclick = () => resolve(false);
		el("without-start").onclick = () => resolve(true);
		drop = reject;
		d.showModal();
	}).finally(() => {
		drop = null;
		d.close();
	});
}

/** Nobody needs the answer any more. */
export const dropQuestion = (): void => drop?.(new CodedError("state", "the machine is not in this tab any more"));

/** The line that stays as long as Linux runs without them. */
export function showWithout(ids: string[], again: () => void): void {
	const t = text.incomplete;
	el("without").hidden = !ids.length;
	if (!ids.length) return;
	el("without-now").textContent = t.now(ids);
	el("without-back").textContent = t.back;
	el("without-back").onclick = () => void ask(t.back, t.backText, t.backYes).then((yes) => { if (yes) again(); });
}
