// SPDX-License-Identifier: 0BSD
// The dialogs "Memory and storage" and "Folders and copies", the state line
// of the copy, and the notices about the storage. storage-page.ts does the
// work. All text is in words.ts.

import { codeOf } from "../../mem/src/codes.ts";
import { diskOf, driveOf, leastDrive, memoryAdvice, memoryChoices, memoryOf, usedOf, type DriveUse } from "./limits.ts";
import type { App } from "./main.ts";
import { releaseFor } from "./releases.ts";
import { canFolders } from "./storage-page.ts";
import { hasPickers, type FolderChoice, type StorageNote } from "./storage.ts";
import { ask, cover, dialog, dropNotice, el, notice } from "./ui.ts";
import { pickFolder } from "./user-files.ts";
import { size, words } from "./words.ts";

const w = words.storage, OTHER = "other";
/** GiB of memory of this PC, as far as the browser tells it. */
const device = (): number | undefined => (navigator as { deviceMemory?: number }).deviceMemory;

function row(...parts: (Node | string)[]): HTMLElement {
	const li = document.createElement("li");
	li.append(...parts);
	return li;
}
function button(text: string, run: () => void, danger = false): HTMLButtonElement {
	return Object.assign(document.createElement("button"), { textContent: text, onclick: run, className: danger ? "danger" : "" });
}
function line(text: string, quiet = false): HTMLElement {
	return Object.assign(document.createElement("span"), { textContent: text, className: quiet ? "quiet" : "" });
}

/** "2 minutes ago". */
export function ago(ms: number, now = Date.now()): string {
	const s = Math.max(0, now - ms) / 1000;
	if (s < 45) return w.justNow;
	if (s < 5400) return w.minutesAgo(Math.max(1, Math.round(s / 60)));
	return s < 129_600 ? w.hoursAgo(Math.round(s / 3600)) : w.daysAgo(Math.round(s / 86_400));
}

export class StorageUi {
	readonly #app: App;

	constructor(app: App) {
		this.#app = app;
		app.storage.addEventListener("note", (e) => this.#note((e as CustomEvent<StorageNote>).detail));
		app.storage.addEventListener("change", () => this.#draw());
		el("s-copy").onclick = () => this.folders();
		el("fo-add").onclick = () => void this.#pick((d) => this.#add(d));
		el("fo-copy").onclick = () => void this.#pick((d) => this.#copyTo(d));
		el("fo-allow").onclick = () => void app.storage.allow();
		setInterval(() => this.#state(), 20_000);
		// A folder can also be dropped on the dialog.
		const d = el("d-folders");
		d.ondragover = (e) => e.preventDefault();
		d.ondrop = (e) => {
			e.preventDefault();
			// The browser gives the handle only during the event.
			const h = (e.dataTransfer?.items[0] as { getAsFileSystemHandle?(): Promise<FileSystemHandle | null> } | undefined)?.getAsFileSystemHandle?.(), copy = !!(e.target as HTMLElement).closest("#fo-copies");
			void h?.then((x) => (x?.kind === "directory" ? copy ? this.#copyTo(x as FileSystemDirectoryHandle) : this.#add(x as FileSystemDirectoryHandle) : this.#say(w.notAFolder)));
		};
	}

	// --- memory and storage -----------------------------------------------------------------

	/** `atLeast`: MiB of memory that a part of the page asks for. */
	async limits(atLeast = 0): Promise<void> {
		const { storage } = this.#app, s = this.#app.session;
		if (!s) return;
		const d = dialog("d-storage"), pick = el<HTMLSelectElement>("st-memory"), own = el<HTMLInputElement>("st-memory-own"), drive = el<HTMLInputElement>("st-drive"), any = el<HTMLInputElement>("st-any"), most = el<HTMLInputElement>("st-most"), disk = el<HTMLInputElement>("st-disk");
		const now = s.memoryMiB, usual = s.system.memoryMiB, pc = device(), choice = storage.choice;
		const sizes = memoryChoices(usual, now, pc);
		pick.replaceChildren(...sizes.map((n) => new Option(n === usual ? w.usual(n) : `${n} MB`, String(n), false, n === now)), new Option(w.otherSize, OTHER));
		if (atLeast > now) pick.value = String(sizes.find((n) => n >= atLeast) ?? sizes.at(-1));
		own.value = String(now);
		el("st-pc").textContent = pc ? w.pcMemory(pc) : "";
		any.checked = !choice.driveMiB;
		most.checked = !!choice.driveMiB;
		el("st-bad").textContent = "";
		const u = await storage.use(), least = leastDrive(u.drive, u.live);
		drive.value = String(choice.driveMiB ? choice.driveMiB / 1024 : Math.max(10, Math.ceil(least)));
		drive.min = String(least);
		disk.value = String(choice.diskGiB ?? u.diskGiB);
		disk.min = String(u.diskGiB);
		el("st-least").textContent = w.leastDrive(least);
		this.#bar(u.drive, choice.driveMiB ?? null);

		const memory = () => (pick.value === OTHER ? memoryOf(own.value) : Number(pick.value));
		const look = () => {
			own.hidden = pick.value !== OTHER;
			const m = memory();
			el("st-advice").textContent = m === null ? w.badMemory : w.advice[memoryAdvice(m, usual, pc)];
			el("st-ok").textContent = m !== now || Number(disk.value) !== u.diskGiB ? w.useAndRestart : w.useIt;
		};
		pick.onchange = own.oninput = disk.oninput = look;
		drive.oninput = () => { most.checked = true; };
		look();
		el("st-ok").onclick = async () => {
			const m = memory(), limit = most.checked ? driveOf(drive.value, least) : null, g = diskOf(disk.value, u.diskGiB);
			const bad = m === null ? w.badMemory : most.checked && limit === null ? w.badDrive(least) : g === null ? w.badDisk(u.diskGiB) : "";
			el("st-bad").textContent = bad;
			if (bad) return;
			d.close();
			await this.#try(async () => {
				if (limit !== (choice.driveMiB ?? null)) await storage.setLimit(limit);
				if (g !== u.diskGiB) await storage.setDisk(g!);
				if (m !== now || g !== u.diskGiB) await s.restart(m === usual ? null : m);
			});
		};
		d.showModal();
	}

	/** What takes the space now. With a limit, the bar is as long as the limit. */
	#bar(u: DriveUse, driveMiB: number | null): void {
		const all = driveMiB ? driveMiB * 1048576 : usedOf(u) || 1, parts: [string, string, number][] = [["changes", w.changes, u.changes], ["image", w.image, u.image], ["memory", w.savedMemory, u.memory]];
		el("st-bar").replaceChildren(...parts.map(([id, , n]) => {
			const s = document.createElement("span");
			s.dataset.part = id;
			s.style.width = `${Math.min(100, n / all * 100)}%`;
			return s;
		}));
		el("st-parts").replaceChildren(...parts.map(([id, text, n]) => {
			const li = row(line(text), line(size(n)));
			li.dataset.part = id;
			return li;
		}));
		el("st-sum").textContent = driveMiB ? w.sumOf(size(usedOf(u)), size(all)) : w.sum(size(usedOf(u)));
	}

	// --- folders and copies --------------------------------------------------------------------

	folders(): void {
		if (!this.#app.session) return;
		this.#say("");
		this.#draw();
		dialog("d-folders").showModal();
	}

	#say(text: string): void {
		el("fo-say").textContent = text;
	}

	/** Run something, and say in the dialog or in a notice why it did not work. */
	async #try(fn: () => Promise<unknown>): Promise<void> {
		try {
			this.#say("");
			await fn();
		} catch (e) {
			const code = codeOf(e), text = code in w.codes ? w.codes[code as keyof typeof w.codes] : words.codes[code] ?? words.didNotWork;
			this.#app.note(`storage: ${(e as Error).message}`);
			if (el<HTMLDialogElement>("d-folders").open) this.#say(text);
			else notice("storage", text);
		}
	}

	async #pick(then: (d: FileSystemDirectoryHandle) => Promise<unknown>): Promise<void> {
		if (!hasPickers()) return this.#say(w.noPicker);
		await this.#try(async () => {
			const d = await pickFolder(true);
			if (d) await then(d);
		});
	}

	#add(d: FileSystemDirectoryHandle): Promise<void> {
		return this.#try(() => this.#app.storage.addFolder(d, el<HTMLInputElement>("fo-read").checked));
	}

	#copyTo(d: FileSystemDirectoryHandle): Promise<void> {
		return this.#try(async () => {
			const s = this.#app.session!, newest = this.#app.newest;
			// The copy has no system in it. On another PC the site must have it.
			if (newest && !await releaseFor({ system: s.record.system, image: s.system.image }, newest, this.#app.content)) return this.#say(w.copyOnlyHere);
			await this.#app.storage.setCopy(d);
		});
	}

	#folderRow(f: FolderChoice): HTMLElement {
		const { storage } = this.#app, n = storage.notes.get(`folder/${f.id}`), waits = storage.waiting.some((x) => x.what === `folder/${f.id}`), state = waits ? "off" : n?.what === "folder" ? n.state : "on";
		const li = row(line(f.name), line(`${storage.session?.system.folders?.path ?? ""}/${f.name}, ${f.readOnly ? w.readOnly : w.readWrite}. ${w.folderState[state]}`, true), button(w.remove, () => void this.#try(() => storage.dropFolder(f.id))));
		li.dataset.state = state;
		return li;
	}

	#draw(): void {
		const { storage } = this.#app, c = storage.choice, can = hasPickers(), s = storage.session, system = !!s && canFolders(s.release, s.record.system);
		el("fo-list").replaceChildren(...(c.folders ?? []).map((f) => this.#folderRow(f)));
		el("fo-none").textContent = !can ? w.noPicker : !system ? s?.system.folders ? w.oldKernel(!!this.#app.newest && canFolders(this.#app.newest, s.record.system)) : w.noFolders : c.folders?.length ? "" : w.noneYet;
		el("fo-add").hidden = el("fo-read-row").hidden = !can || !system;
		el("fo-copies").hidden = !this.#app.offered.copy;
		el("fo-copy").hidden = !can || !!c.base;
		el("fo-allow").hidden = !storage.waiting.length;
		el("fo-copy-now").hidden = el("fo-copy-stop").hidden = !c.copy;
		el("fo-copy-now").onclick = () => void this.#try(() => storage.copyNow());
		el("fo-copy-stop").onclick = () => void this.#try(() => storage.dropCopy());
		el("fo-copy").textContent = c.copy ? w.otherFolder : w.pickFolder;
		this.#state();
		if (storage.waiting.length && this.#app.session?.state === "running") notice("allow", w.waits(storage.waiting.map((x) => x.name).join(", ")), [{ text: w.connect, run: () => storage.allow() }], w.notNow);
		else dropNotice("allow");
	}

	/** The state line of the copy, in the dialog and at the bottom of the page. */
	#state(): void {
		const { storage } = this.#app, { copy } = storage.choice, n = storage.notes.get("copy"), waits = storage.waiting.some((x) => x.what === "copy");
		const text = !copy ? "" : waits ? w.copyWaits(copy.folder) : n?.what === "copy" && n.state === "failed" ? w.copyFailed(copy.folder) : n?.what === "copy" && n.state === "works" && !copy.saved ? w.copyWorks(copy.folder) : copy.saved ? w.copyAt(copy.folder, ago(copy.saved)) : n?.what === "copy" ? w.copyWorks(copy.folder) : w.copyNotYet(copy.folder);
		el("s-copy").textContent = text;
		el("s-copy").hidden = !text;
		el("fo-copy-state").textContent = text ? `${text}.` : w.noCopy;
	}

	// --- notes of the worker -----------------------------------------------------------------------

	#note(n: StorageNote): void {
		const { storage } = this.#app;
		if (n.what === "base") {
			cover(n.state === "lost" ? w.baseLost : n.state === "changed" ? w.baseChanged : n.state === "damaged" ? w.baseDamaged : "");
			if (n.state === "damaged") notice("base", w.baseChoice, [{ text: words.tryAgain, run: () => this.#try(() => storage.tryBase()) }, { text: w.goOnWithout, run: () => this.#try(() => storage.withoutDamaged()) }], "");
			else dropNotice("base");
			this.#app.note(`base: ${n.state} ${n.why ?? ""}`);
		} else if (n.what === "limit") {
			if (n.state === "refused") return this.#app.note("limit: this Linux does not take the number");
			if (n.state === "ok") dropNotice("limit");
			else notice("limit", w.limitReached, [{ text: w.change, run: () => this.limits() }]);
		} else if (n.what === "not-saved") {
			const f = storage.choice.folders?.find((x) => x.id === n.id);
			notice("not-saved", w.notSaved(`${f?.name ?? ""}${n.path}`, n.name === "QuotaExceededError" ? w.driveFull : n.name === "FsError" ? w.changedThere : w.refused));
		} else if (n.what === "folder" && (n.state === "lost" || n.state === "failed")) {
			const f = storage.choice.folders?.find((x) => x.id === n.id);
			notice(`folder-${n.id}`, w.folderLost(f?.name ?? ""));
		} else if (n.what === "copy" && n.state === "failed") {
			const { disk } = n, folder = storage.choice.copy?.folder ?? "";
			if (disk) void ask(w.replaceCopyTitle, w.replaceCopy(folder), w.replace, true).then((yes) => {
				// The user can have picked another folder while the question was open.
				if (storage.choice.copy?.id === n.to) void this.#try(() => (yes ? storage.replaceCopy(disk) : storage.dropCopy()));
			});
			else if (n.error?.name === "ForeignFileError") notice("copy", w.copyForeign(folder));
			else notice("copy", w.copyFailedWhy(storage.choice.copy?.folder ?? ""), [{ text: words.tryAgain, run: () => this.#try(() => storage.copyNow()) }]);
		} else if (n.what === "copy" && n.state === "done") dropNotice("copy");
		this.#draw();
	}
}
