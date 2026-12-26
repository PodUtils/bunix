// SPDX-License-Identifier: 0BSD
// The two pages of "Use your own Linux": what it takes, and what it does.

import { diskDir } from "../../../disk/src/place.ts";
import { codeOf } from "../../../mem/src/codes.ts";
import { diskRef, type MachineRecord } from "../machines.ts";
import type { App } from "../main.ts";
import { part, type Release } from "../release.ts";
import { onFiles, saveFile } from "../store.ts";
import { say, size } from "../words.ts";
import { Messages } from "./asking.ts";
import { h } from "./dom.ts";
import { drawFrame, plain } from "./frame.ts";
import { imageName, type OwnStep, type OwnView } from "./own.ts";
import { text } from "./words.ts";

const STEPS: OwnStep[] = ["helper", "tools", "read", "keep"];

export interface OwnChoice {
	/** The name that the user has typed. */
	name: string;
	/** Why the last try did not work. */
	no: string;
}

export function drawChoice(root: HTMLElement, x: OwnChoice, start: (source: File | string) => void, back: () => void): void {
	const t = text.own, why = h("p", { className: "trouble", id: "setup-no", role: "alert", tabindex: -1, hidden: !x.no }, x.no);
	const file = h("input", { type: "file", hidden: true, id: "own-file" }), name = h("input", { type: "text", id: "own-name", value: x.name, placeholder: "fedora:latest", autocomplete: "off", spellcheck: "false", "aria-describedby": "own-name-help" });
	file.onchange = () => { if (file.files?.[0]) start(file.files[0]); };
	const get = () => {
		x.name = name.value.trim();
		const image = imageName(x.name);
		if (image) return start(image);
		why.textContent = t.badName;
		why.hidden = false;
		name.setAttribute("aria-invalid", "true");
		name.focus();
	};
	name.onkeydown = (e: KeyboardEvent) => {
		if (e.key !== "Enter" || e.repeat) return;
		e.preventDefault();
		get();
	};
	drawFrame(root, ["welcome", "progress"], "welcome", {
		title: t.title, lead: t.lead,
		body: [
			h("p", { className: "quiet" }, t.arm), h("p", { className: "quiet" }, t.time), why,
			h("h2", {}, t.fileTitle), h("p", {}, t.file), h("p", { className: "row" }, h("button", { className: "main", id: "own-choose", onclick: () => file.click() }, t.choose), file),
			h("h2", {}, t.imageTitle), h("div", { className: "field" }, h("label", { for: "own-name" }, t.image), name, h("p", { className: "quiet", id: "own-name-help" }, t.imageHelp)),
			h("p", { className: "row" }, h("button", { className: "plain", id: "own-get", onclick: get }, t.get)),
		],
		side: [plain(text.back, back, "setup-back")],
	});
	(x.no ? why : root.querySelector<HTMLElement>("h1"))?.focus({ preventScroll: true });
}

/** The work, step after step. */
export class OwnProgress implements OwnView {
	#rows = {} as Record<OwnStep, { li: HTMLElement; more: HTMLElement; word: HTMLElement }>;
	#said = h("p", { className: "for-reader", role: "status" });
	#says = new Messages();

	constructor(root: HTMLElement, onStop: () => void) {
		const t = text.own;
		drawFrame(root, ["welcome", "progress"], "progress", {
			title: t.working, lead: t.workingLead,
			body: [this.#said, h("ol", { className: "setup-steps" }, STEPS.map((s) => {
				const more = h("span", { className: "step-more" }), word = h("span", { className: "for-reader" }, text.progress.later), li = h("li", { "data-step": s, "data-s": "next" }, h("span", {}, t.steps[s]), word, more);
				this.#rows[s] = { li, more, word };
				return li;
			})), this.#says.box],
			side: [plain(t.stop, onStop, "setup-stop")],
		});
		root.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
	}

	step(now: OwnStep): void {
		const at = STEPS.indexOf(now);
		for (const [i, s] of STEPS.entries()) {
			const { li, more, word } = this.#rows[s], is = i < at ? "done" : i === at ? "now" : "next";
			li.dataset.s = is;
			if (is !== "now") more.textContent = "";
			word.textContent = is === "done" ? text.progress.done : is === "now" ? text.progress.now : text.progress.later;
		}
		this.#said.textContent = text.own.steps[now];
	}
	bytes(n: number): void {
		this.#rows.read.more.textContent = text.own.bytes(size(n));
	}
	far(what: string, percent: number | null): void {
		const words = text.own.parts[what];
		if (words) this.#rows.read.more.textContent = percent === null ? words : `${words}: ${percent}%`;
	}
	line(s: string): void {
		this.#says.line(s);
	}
}

/** Call with the machine claim held. End the signal when this tab gives up the claim. */
export async function checkOwnStart(app: Pick<App, "base" | "content">, record: MachineRecord, release: Release, stop: AbortSignal): Promise<void> {
	stop.throwIfAborted();
	if (!record.own) return;
	const system = release.systems[record.system]!;
	const base = [system.image, ...system.layers ?? []].map(digest => part(release, digest));
	if (!base.some(p => p.own)) return;
	const codec = await app.content.bytes(part(release, system.runtime), "codec.wasm");
	const fault = await app.content.hold(() => onFiles(app.base, { t: "check-own", base, codec }, undefined, stop));
	stop.throwIfAborted();
	if (!fault) return;

	// Setup can stop after the data disk exists. Offer export unless the disk is known to be absent.
	const canExport = await diskDir(diskRef(record.id)).then(() => true, e => codeOf(e) !== "disk-none");
	stop.throwIfAborted();
	const name = record.title || record.name || system.title;
	const volume = fault.index ? `System layer ${fault.index}` : "The base system image";
	const title = h("h2", { id: "own-repair-title" }, `Repair ${name}`);
	const reason = fault.reason === "incomplete"
		? `${volume} passed the check, but the browser could not finish saving it. Close other tabs that use this Linux, check the free space, then reload this page.`
		: `${volume} is ${fault.reason}. Choose a whole copy of this Linux to repair its system files.`;
	const detail = h("p", {}, reason, canExport && " Your current data disk stays in place.");
	const status = h("p", { role: "status" });
	const input = h("input", { type: "file", accept: ".bunix", hidden: true });
	const choose = h("button", { className: "main", onclick: () => input.click() }, "Choose a whole copy");
	const save = h("button", { className: "plain" }, "Save my data disk");
	const explain = h("p", {}, "Without a whole copy, you can save the data disk. This needs temporary space in this browser. Extract data.img from the tar file and open it with an ext4 reader. Look under distros for your Linux, then open its upper folder.");
	const busy = (working: boolean) => { choose.disabled = save.disabled = working; };
	save.onclick = async () => {
		if (save.disabled || stop.aborted) return;
		busy(true);
		status.textContent = "Preparing a copy of the data disk…";
		try {
			const result = await saveFile(`linux-data-${crypto.randomUUID()}.tar`, async to => {
				await onFiles(app.base, { t: "save-own-data", machine: record.id, base: { image: system.image, layers: system.layers ?? [] }, to },
					(done, all) => { status.textContent = `Saving the data disk: ${size(done)} of ${size(all)}.`; }, stop);
			}, 0);
			status.textContent = result === "saved" ? "The data disk was saved." : result === "download" ? "Check your downloads for the data disk." : "";
		} catch (e) {
			const code = codeOf(e);
			if (code === "disk-none") {
				detail.textContent = reason;
				save.hidden = explain.hidden = true;
				status.textContent = "There is no complete data disk to save.";
			} else {
				status.textContent = code === "disk-full" ? "There is too little space to save the data disk. Free space and try again."
					: "The data disk could not be saved.";
			}
		} finally {
			busy(false);
			if (save.hidden) choose.focus();
		}
	};
	const home = h("a", { href: "?home" }, "Back to my machines");
	const dialog = h("dialog", { "aria-labelledby": title.id }, title, detail, canExport && explain, status, h("div", { className: "row" }, choose, canExport && save, home), input);
	const done = Promise.withResolvers<void>();
	const leave = () => done.reject(stop.reason);
	input.onchange = async () => {
		const file = input.files?.[0];
		input.value = "";
		if (!file || stop.aborted || choose.disabled) return;
		busy(true);
		status.textContent = "Checking the copy and repairing the system files…";
		try {
			if (await app.content.hold(() => onFiles(app.base, { t: "repair-own", base, codec, file }, undefined, stop))) {
				done.resolve();
			} else {
				status.textContent = "Some system files still need repair. Choose a whole copy of this Linux and try again.";
			}
		} catch (e) {
			const code = codeOf(e);
			status.textContent = code === "disk-other" ? "This copy has different system files. Choose a whole copy of this Linux."
				: code === "content-damaged" || code === "disk-damaged" ? "This copy is damaged. Choose another whole copy." : say(code);
		} finally {
			busy(false);
		}
	};
	dialog.oncancel = e => { e.preventDefault(); home.click(); };
	stop.addEventListener("abort", leave, { once: true });
	document.body.append(dialog);
	try {
		dialog.showModal();
		await done.promise;
		stop.throwIfAborted();
	} finally {
		stop.removeEventListener("abort", leave);
		dialog.close();
		dialog.remove();
	}
}
