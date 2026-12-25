// SPDX-License-Identifier: 0BSD
// A blocked read can resume from the same file at a new location.

import { codeOf } from "../../../mem/src/codes.ts";
import type { StoragePage } from "../storage-page.ts";
import type { StorageNote } from "../storage.ts";
import { cover, dropNotice, el, notice, type Action } from "../ui.ts";
import { pickSaved } from "../user-files.ts";
import { words } from "../words.ts";

type BaseNote = Extract<StorageNote, { what: "base" }>;

export function showBase(storage: StoragePage, n: BaseNote): void {
	const w = words.storage, s = storage.session;
	if (n.state === "ok") {
		cover("");
		dropNotice("base");
		return;
	}
	const blocked = n.state === "lost" ? w.baseLost : n.state === "changed" ? w.baseChanged : n.state === "damaged" ? w.baseDamaged : "";
	cover(blocked);
	const message = n.state === "damaged" ? w.baseChoice : blocked || "Linux is running with a damaged file. Programs that read a damaged part get an error. Pick a good copy to restore those reads.";
	const active = () => storage.session === s && storage.notes.get("base") === n;
	const actions: Action[] = [];
	const action = (text: string, work: () => Promise<void>) => {
		actions.push({ text, run: async () => {
			if (!active()) return;
			let detail = "";
			try {
				await work();
			} catch (e) {
				detail = words.codes[codeOf(e)] ?? words.didNotWork;
			}
			// Closing the picker or selecting a different file leaves recovery available.
			if (active()) notice("base", detail ? `${detail} ${message}` : message, actions, "");
		} });
	};
	action(words.tryAgain, () => storage.tryBase());
	if (n.state === "damaged") action(w.goOnWithout, () => storage.withoutDamaged());
	if (s && typeof (globalThis as { showOpenFilePicker?: unknown }).showOpenFilePicker === "function") {
		action(el("problem-file").textContent?.trim() || "Pick the file", async () => {
			const file = await pickSaved();
			if (active() && file && "getFile" in file) await storage.setBase(s.record, file);
		});
	}
	notice("base", message, actions, "");
}
